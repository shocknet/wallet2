
import { combineReducers, createSlice, type PayloadAction, type Reducer, type ReducersMapObject } from "@reduxjs/toolkit";
import { createMigrate, persistReducer, REHYDRATE, type Storage } from "redux-persist";
import { describe, expect, it, vi } from "vitest";
import { makeScopedPersistedReducer } from "./buildPersistedScopedReducer";
import { memoryStorage, type MemoryStorage } from "@tests/support/memoryStorage";
import { createStore } from "../store/createStore";
import { ScopeRestoreError, type ScopeMountOptions } from "./scopeHost";
import { defineScopedModule, scopedPersistKey, scopedStorageKey, type ScopeSession, type ScopedReducerContext } from "./scopedModule";

const dataKey = {} as CryptoKey;

type HostSpecSession = ScopeSession & { dataKey: CryptoKey };

const notesSlice = createSlice({
	name: "notes",
	initialState: { text: "" },
	reducers: {
		setText(state, action: PayloadAction<string>) {
			state.text = action.payload;
		},
	},
});
const { setText } = notesSlice.actions;

const labelsSlice = createSlice({
	name: "labels",
	initialState: { name: "" },
	reducers: {
		setLabel(state, action: PayloadAction<string>) {
			state.name = action.payload;
		},
	},
});
const { setLabel } = labelsSlice.actions;

function testModule(name: string, reducer: Reducer, storage: MemoryStorage) {
	return defineScopedModule({
		persistBaseKey: name,
		createReducer: ({ scopeId }) => makeScopedPersistedReducer(reducer, name, scopeId, { storage }),
	});
}

function openScope(options?: {
	storage?: MemoryStorage;
	createScopedReducer?: (context: ScopedReducerContext) => {
		reducer: Reducer;
		persistKeys: readonly string[];
	};
	reducers?: ReducersMapObject;
}) {
	const storage = options?.storage ?? memoryStorage();
	const notes = testModule("notes", notesSlice.reducer, storage);
	const labels = testModule("labels", labelsSlice.reducer, storage);
	const fallback = options?.createScopedReducer;
	function createScopedReducer(context: HostSpecSession & { storage: Storage }) {
		if (fallback) return fallback(context);
		return {
			reducer: combineReducers({
				notes: notes.createReducer(context),
				labels: labels.createReducer(context),
			}),
			persistKeys: [notes.persistKey(context.scopeId), labels.persistKey(context.scopeId)],
		};
	}
	const created = createStore({
		reducers: options?.reducers ?? {},
		createScopedReducer,
		storage,
		prependMiddleware: [],
		appendMiddleware: [],
	});
	return {
		storage,
		...created,
		mountScope: (
			scopeId: string,
			options?: ScopeMountOptions,
		) => created.mountScope({ scopeId, dataKey }, options),
	};
}

type MountedScope = {
	notes: { text: string };
	labels: { name: string };
};

function mountedScope(scoped: unknown): MountedScope {
	if (scoped === null || typeof scoped !== "object") throw new Error("scope is not mounted");
	return scoped as MountedScope;
}

function delay(ms: number) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRehydrate(action: unknown): action is { type: string; key: string } {
	return typeof action === "object"
		&& action !== null
		&& "type" in action
		&& "key" in action
		&& (action as { type: unknown }).type === REHYDRATE
		&& typeof (action as { key: unknown }).key === "string";
}

describe("scope host", () => {
	it("mounts each module at its initial state when nothing is stored", async () => {
		const { store, mountScope } = openScope();
		await mountScope("alice");
		const scoped = mountedScope(store.getState().scoped);
		expect(scoped.notes.text).toBe("");
		expect(scoped.labels.name).toBe("");
	});

	it("keeps an unsaved draft when mounting the scope that is already active", async () => {
		const { store, mountScope } = openScope();
		await mountScope("alice");
		store.dispatch(setText("draft"));
		await mountScope("alice");
		expect(mountedScope(store.getState().scoped).notes.text).toBe("draft");
	});

	it("restores each module when switching away and back", async () => {
		const { store, mountScope } = openScope();
		await mountScope("alice");
		store.dispatch(setText("hello"));
		store.dispatch(setLabel("home"));
		await mountScope("bob");
		expect(mountedScope(store.getState().scoped).notes.text).toBe("");
		expect(mountedScope(store.getState().scoped).labels.name).toBe("");
		await mountScope("alice");
		expect(mountedScope(store.getState().scoped).notes.text).toBe("hello");
		expect(mountedScope(store.getState().scoped).labels.name).toBe("home");
	});

	it("runs queued switches one after another", async () => {
		const { store, mountScope } = openScope();
		await mountScope("alice");
		store.dispatch(setText("hello"));
		const toBob = mountScope("bob");
		const toCarol = mountScope("carol");
		await toBob;
		await toCarol;
		expect(mountedScope(store.getState().scoped).notes.text).toBe("");
		await mountScope("alice");
		expect(mountedScope(store.getState().scoped).notes.text).toBe("hello");
	});

	it("leaves storage untouched and stays empty when the first mount cannot rehydrate", async () => {
		const storage = memoryStorage();
		const notesKey = scopedStorageKey("notes", "bob");
		await storage.setItem(notesKey, "not-json");
		const { store, persistor, mountScope } = openScope({ storage });

		await expect(mountScope("bob")).rejects.toBeInstanceOf(ScopeRestoreError);
		expect(store.getState().scoped).toBeNull();
		await persistor.flush();
		expect(await storage.getItem(notesKey)).toBe("not-json");
		expect(storage.snapshot()[scopedStorageKey("labels", "bob")]).toBeUndefined();
	});

	it("restores the previous scope when a switch cannot rehydrate", async () => {
		const storage = memoryStorage();
		const { store, persistor, mountScope } = openScope({ storage });
		await mountScope("alice");
		store.dispatch(setText("hello"));
		store.dispatch(setLabel("home"));
		const notesKey = scopedStorageKey("notes", "bob");
		await storage.setItem(notesKey, "not-json");

		const error = await mountScope("bob").then(() => {
			throw new Error("switch should have failed");
		}, (reason: unknown) => reason);

		expect(error).toBeInstanceOf(ScopeRestoreError);
		expect((error as ScopeRestoreError).failures.map((failure) => failure.key)).toEqual([scopedPersistKey("notes", "bob")]);
		const scoped = mountedScope(store.getState().scoped);
		expect(scoped.notes.text).toBe("hello");
		expect(scoped.labels.name).toBe("home");
		await persistor.flush();
		expect(await storage.getItem(notesKey)).toBe("not-json");
		expect(storage.snapshot()[scopedStorageKey("labels", "bob")]).toBeUndefined();
	});

	it("mounts a later scope after a failed first mount", async () => {
		const storage = memoryStorage();
		await storage.setItem(scopedStorageKey("notes", "bob"), "not-json");
		const { store, mountScope } = openScope({ storage });
		await expect(mountScope("bob")).rejects.toBeInstanceOf(ScopeRestoreError);
		await mountScope("alice");
		expect(mountedScope(store.getState().scoped).notes.text).toBe("");
	});

	it("treats a migration failure as a rehydrate error and does not write storage", async () => {
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
		try {
			const storage = memoryStorage();
			const key = scopedStorageKey("notes", "bob");
			const stored = JSON.stringify({
				text: JSON.stringify("hello"),
				_persist: JSON.stringify({ version: -1, rehydrated: true }),
			});
			await storage.setItem(key, stored);
			const broken = defineScopedModule({
				persistBaseKey: "notes",
				createReducer: ({ scopeId }) => makeScopedPersistedReducer(
					notesSlice.reducer,
					"notes",
					scopeId,
					{
						storage,
						version: 1,
						migrate: createMigrate({
							1: () => {
								throw new Error("bad migrate");
							},
						}),
					},
				),
			});
			const { store, persistor, mountScope } = openScope({
				storage,
				createScopedReducer: (context) => ({
					reducer: combineReducers({
						notes: broken.createReducer(context),
					}),
					persistKeys: [broken.persistKey(context.scopeId)],
				}),
			});
			await expect(mountScope("bob")).rejects.toBeInstanceOf(ScopeRestoreError);
			expect(store.getState().scoped).toBeNull();
			await persistor.flush();
			expect(await storage.getItem(key)).toBe(stored);
		} finally {
			consoleError.mockRestore();
		}
	});

	it("rehydrates the next scope outside the store", async () => {
		const storage = memoryStorage();
		const prefsSlice = createSlice({
			name: "prefs",
			initialState: { theme: "dark" },
			reducers: {
				setTheme(state, action: PayloadAction<string>) {
					state.theme = action.payload;
				},
			},
		});
		const { store, mountScope } = openScope({
			storage,
			reducers: {
				prefs: persistReducer({ key: "prefs", storage, timeout: 50 }, prefsSlice.reducer),
			},
		});
		await mountScope("alice");
		await delay(80);
		const keys: string[] = [];
		const dispatch = store.dispatch;
		store.dispatch = ((action: unknown) => {
			if (isRehydrate(action)) keys.push(action.key);
			return dispatch(action as never);
		}) as typeof store.dispatch;

		await mountScope("bob");
		await delay(80);
		expect(keys).toEqual([]);
		expect(mountedScope(store.getState().scoped).notes.text).toBe("");
		expect(mountedScope(store.getState().scoped).labels.name).toBe("");
	});

	it("runs beforeCommit while the current scope is still published", async () => {
		const { store, mountScope } = openScope();
		await mountScope("alice");
		store.dispatch(setText("hello"));
		let published = "";
		await mountScope("bob", {
			beforeCommit: () => {
				published = mountedScope(store.getState().scoped).notes.text;
			},
		});
		expect(published).toBe("hello");
		expect(mountedScope(store.getState().scoped).notes.text).toBe("");
	});

	it("skips beforeCommit when the next scope cannot rehydrate", async () => {
		const storage = memoryStorage();
		const { store, mountScope } = openScope({ storage });
		await mountScope("alice");
		store.dispatch(setText("hello"));
		await storage.setItem(scopedStorageKey("notes", "bob"), "not-json");
		const beforeCommit = vi.fn();

		await expect(mountScope("bob", { beforeCommit })).rejects.toBeInstanceOf(ScopeRestoreError);

		expect(beforeCommit).not.toHaveBeenCalled();
		expect(mountedScope(store.getState().scoped).notes.text).toBe("hello");
	});

	it("keeps the current scope when beforeCommit throws", async () => {
		const { store, mountScope } = openScope();
		await mountScope("alice");
		store.dispatch(setText("hello"));

		await expect(mountScope("bob", {
			beforeCommit: () => {
				throw new Error("unload failed");
			},
		})).rejects.toThrow(/unload failed/);

		expect(mountedScope(store.getState().scoped).notes.text).toBe("hello");
	});

	it("clears the departing scope and skips commit and storage writes if assertCommit throws after beforeCommit resolves", async () => {
		const storage = memoryStorage();
		const { store, persistor, mountScope } = openScope({ storage });
		await mountScope("bob");
		store.dispatch(setText("stale-bob"));
		await persistor.flush();

		await mountScope("alice");
		store.dispatch(setText("hello"));
		await persistor.flush();

		const bobNotesKey = scopedStorageKey("notes", "bob");
		let valid = true;
		let beforeCommitEntered!: () => void;
		const onBeforeCommitEntered = new Promise<void>((resolve) => {
			beforeCommitEntered = resolve;
		});
		let finishBeforeCommit!: () => void;
		const beforeCommitPromise = new Promise<void>((resolve) => {
			finishBeforeCommit = resolve;
		});

		let beforeCommitSawValid = false;
		const mountingBob = mountScope("bob", {
			beforeCommit: async () => {
				beforeCommitEntered();
				await beforeCommitPromise;
				beforeCommitSawValid = valid;
			},
			assertCommit: () => {
				if (!valid) throw new Error("superseded");
			},
		});

		// Wait until staging finished and beforeCommit is actively running.
		await onBeforeCommitEntered;

		// Write newer state into Bob's storage while the superseded mount is paused.
		const newerBobPayload = JSON.stringify({
			text: JSON.stringify("newer-bob"),
			_persist: JSON.stringify({ version: -1, rehydrated: true }),
		});
		await storage.setItem(bobNotesKey, newerBobPayload);

		// Resolve beforeCommit while valid is still true, then invalidate in a follow-up microtask
		// after beforeCommit finishes and before mountInternal commits.
		finishBeforeCommit();
		void beforeCommitPromise.then(() => {
			valid = false;
		});

		await expect(mountingBob).rejects.toThrow("superseded");
		expect(beforeCommitSawValid).toBe(true);
		expect(store.getState().scoped).toBeNull();

		// Let any queued microtasks/timers settle and confirm staged REHYDRATE did not overwrite newerBobPayload.
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(await storage.getItem(bobNotesKey)).toBe(newerBobPayload);

		// Mounting Bob afterwards loads the newer persisted state cleanly.
		await mountScope("bob");
		expect(mountedScope(store.getState().scoped).notes.text).toBe("newer-bob");
	});

	it("reloads saves from beforeCommit so editing an unrelated field preserves them", async () => {
		const storage = memoryStorage();
		const settingsSlice = createSlice({
			name: "settings",
			initialState: { favoriteSource: null as string | null, fiatCurrency: "USD" },
			reducers: {
				setFavoriteSource(state, action: PayloadAction<string | null>) {
					state.favoriteSource = action.payload;
				},
				setFiatCurrency(state, action: PayloadAction<string>) {
					state.fiatCurrency = action.payload;
				},
			},
		});
		const settingsModule = defineScopedModule({
			persistBaseKey: "settings",
			createReducer: ({ scopeId }) => makeScopedPersistedReducer(
				settingsSlice.reducer,
				"settings",
				scopeId,
				{ storage },
			),
		});

		const { store, persistor, mountScope } = openScope({
			storage,
			createScopedReducer: (context) => ({
				reducer: combineReducers({
					settings: settingsModule.createReducer(context),
				}),
				persistKeys: [settingsModule.persistKey(context.scopeId)],
			}),
		});

		await mountScope("bob");
		store.dispatch(settingsSlice.actions.setFiatCurrency("USD"));
		await persistor.flush();

		await mountScope("alice");
		store.dispatch(settingsSlice.actions.setFiatCurrency("GBP"));
		await persistor.flush();

		const bobSettingsKey = scopedStorageKey("settings", "bob");
		let beforeCommitEntered!: () => void;
		const onBeforeCommitEntered = new Promise<void>((resolve) => {
			beforeCommitEntered = resolve;
		});
		let finishBeforeCommit!: () => void;
		const beforeCommitPromise = new Promise<void>((resolve) => {
			finishBeforeCommit = resolve;
		});

		const mountingBob = mountScope("bob", {
			beforeCommit: async () => {
				beforeCommitEntered();
				await beforeCommitPromise;
			},
		});

		await onBeforeCommitEntered;

		// Tab A updates favoriteSource while Tab B is tearing down Alice in beforeCommit.
		await storage.setItem(bobSettingsKey, JSON.stringify({
			favoriteSource: JSON.stringify("src-1"),
			fiatCurrency: JSON.stringify("USD"),
			_persist: JSON.stringify({ version: -1, rehydrated: true }),
		}));
		finishBeforeCommit();

		await mountingBob;
		const mounted = store.getState().scoped as {
			settings: { favoriteSource: string | null; fiatCurrency: string };
		};
		expect(mounted.settings.favoriteSource).toBe("src-1");

		// Editing only fiatCurrency must preserve Tab A's favoriteSource.
		store.dispatch(settingsSlice.actions.setFiatCurrency("EUR"));
		await persistor.flush();
		const persisted = JSON.parse((await storage.getItem(bobSettingsKey))!) as Record<string, string>;
		expect(JSON.parse(persisted.favoriteSource)).toBe("src-1");
		expect(JSON.parse(persisted.fiatCurrency)).toBe("EUR");
	});

	it("suppresses rehydration writeback when a newer save lands right after the final read", async () => {
		const backing = memoryStorage();
		const bobNotesKey = scopedStorageKey("notes", "bob");
		let pauseNextRead = false;
		let readPaused!: () => void;
		const onReadPaused = new Promise<void>((resolve) => {
			readPaused = resolve;
		});
		let releaseRead!: () => void;
		const gateRead = new Promise<void>((resolve) => {
			releaseRead = resolve;
		});

		const storage: MemoryStorage = {
			...backing,
			getItem: async (key: string) => {
				const value = await backing.getItem(key);
				if (pauseNextRead && key === bobNotesKey) {
					pauseNextRead = false;
					readPaused();
					await gateRead;
				}
				return value;
			},
			setItem: (key: string, value: string) => backing.setItem(key, value),
			removeItem: (key: string) => backing.removeItem(key),
			snapshot: () => backing.snapshot(),
		};

		const { store, persistor, mountScope } = openScope({ storage });
		await mountScope("bob");
		store.dispatch(setText("save-0"));
		await persistor.flush();

		await mountScope("alice");
		store.dispatch(setText("alice-note"));
		await persistor.flush();

		const mountingBob = mountScope("bob", {
			beforeCommit: () => {
				pauseNextRead = true;
			},
		});

		await onReadPaused;
		// Write save-1 after the post-beforeCommit read already captured save-0.
		const save1 = JSON.stringify({
			text: JSON.stringify("save-1"),
			_persist: JSON.stringify({ version: -1, rehydrated: true }),
		});
		await backing.setItem(bobNotesKey, save1);
		releaseRead();

		await mountingBob;
		await persistor.flush();
		await delay(20);

		expect(await backing.getItem(bobNotesKey)).toBe(save1);

		// Subsequent edits must still persist normally.
		store.dispatch(setText("save-2"));
		await persistor.flush();
		expect(JSON.parse(JSON.parse((await backing.getItem(bobNotesKey))!).text)).toBe("save-2");
	});

	it("aborts cleanly if assertCommit fails while post-beforeCommit reload is pending", async () => {
		const backing = memoryStorage();
		const bobNotesKey = scopedStorageKey("notes", "bob");
		let valid = true;
		let pauseNextRead = false;
		let readPaused!: () => void;
		const onReadPaused = new Promise<void>((resolve) => {
			readPaused = resolve;
		});
		let releaseRead!: () => void;
		const gateRead = new Promise<void>((resolve) => {
			releaseRead = resolve;
		});

		const storage: MemoryStorage = {
			...backing,
			getItem: async (key: string) => {
				const value = await backing.getItem(key);
				if (pauseNextRead && key === bobNotesKey) {
					pauseNextRead = false;
					readPaused();
					await gateRead;
				}
				return value;
			},
			setItem: (key: string, value: string) => backing.setItem(key, value),
			removeItem: (key: string) => backing.removeItem(key),
			snapshot: () => backing.snapshot(),
		};

		const { store, persistor, mountScope } = openScope({ storage });
		await mountScope("bob");
		store.dispatch(setText("bob-initial"));
		await persistor.flush();

		await mountScope("alice");
		store.dispatch(setText("alice-note"));
		await persistor.flush();

		let assertCalls = 0;
		const mountingBob = mountScope("bob", {
			beforeCommit: () => {
				pauseNextRead = true;
			},
			assertCommit: () => {
				assertCalls += 1;
				if (!valid) throw new Error("superseded-during-reload");
			},
		});

		await onReadPaused;
		expect(assertCalls).toBe(1);
		valid = false;
		releaseRead();

		await expect(mountingBob).rejects.toThrow("superseded-during-reload");
		expect(assertCalls).toBe(2);
		expect(store.getState().scoped).toBeNull();
	});

	it("times out stalled initial and post-beforeCommit storage reads and releases the queue", async () => {
		const backing = memoryStorage();
		const stalledInitialKey = scopedStorageKey("notes", "stalled-initial");
		const stalledReloadKey = scopedStorageKey("notes", "stalled-reload");
		let stallReload = false;
		const storage: MemoryStorage = {
			...backing,
			getItem: (key: string) => {
				if (key === stalledInitialKey) return new Promise(() => undefined);
				if (stallReload && key === stalledReloadKey) return new Promise(() => undefined);
				return backing.getItem(key);
			},
			setItem: (key: string, value: string) => backing.setItem(key, value),
			removeItem: (key: string) => backing.removeItem(key),
			snapshot: () => backing.snapshot(),
		};

		const timedNotes = defineScopedModule({
			persistBaseKey: "notes",
			createReducer: ({ scopeId }) => makeScopedPersistedReducer(
				notesSlice.reducer,
				"notes",
				scopeId,
				{ storage, timeout: 40 },
			),
		});
		const timedLabels = defineScopedModule({
			persistBaseKey: "labels",
			createReducer: ({ scopeId }) => makeScopedPersistedReducer(
				labelsSlice.reducer,
				"labels",
				scopeId,
				{ storage, timeout: 40 },
			),
		});

		const { store, mountScope } = openScope({
			storage,
			createScopedReducer: (context) => ({
				reducer: combineReducers({
					notes: timedNotes.createReducer(context),
					labels: timedLabels.createReducer(context),
				}),
				persistKeys: [
					timedNotes.persistKey(context.scopeId),
					timedLabels.persistKey(context.scopeId),
				],
			}),
		});

		await backing.setItem(
			scopedStorageKey("notes", "healthy"),
			JSON.stringify({
				text: JSON.stringify("healthy-note"),
				_persist: JSON.stringify({ version: -1, rehydrated: true }),
			}),
		);

		const stalledInitial = mountScope("stalled-initial");
		const healthyAfterInitial = mountScope("healthy");
		await expect(stalledInitial).rejects.toBeInstanceOf(ScopeRestoreError);
		await healthyAfterInitial;
		expect(mountedScope(store.getState().scoped).notes.text).toBe("healthy-note");

		const stalledReload = mountScope("stalled-reload", {
			beforeCommit: () => {
				stallReload = true;
			},
		});
		const healthyAfterReload = mountScope("healthy");
		await expect(stalledReload).rejects.toBeInstanceOf(ScopeRestoreError);
		await healthyAfterReload;
		expect(mountedScope(store.getState().scoped).notes.text).toBe("healthy-note");
	});

	it("rejects an empty scope id", async () => {
		const { mountScope } = openScope();
		await expect(mountScope(" ")).rejects.toThrow(/scope id/);
	});
});

