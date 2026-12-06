import { createAction, type Reducer } from "@reduxjs/toolkit";
import { PAUSE, PERSIST, REHYDRATE, type Persistor, type Storage } from "redux-persist";


export type ScopeSession = {
	scopeId: string;
};

export const scopeCommitted = createAction("@@scope/commit");
export const scopeCleared = createAction("@@scope/clear");

export type ScopeBeforeCommitControls = {
	clearActiveScope: () => void;
};

export type ScopeMountOptions = {
	beforeCommit?: (controls: ScopeBeforeCommitControls) => Promise<void> | void;
	assertCommit?: () => void;
};

export type ScopedReducerBundle<R extends Reducer> = {
	reducer: R;
	persistKeys: readonly string[];
};

export type ScopeRehydrateFailure = {
	key: string;
	error: unknown;
};

export class ScopeRestoreError extends Error {
	readonly failures: readonly ScopeRehydrateFailure[];

	constructor(failures: readonly ScopeRehydrateFailure[]) {
		super("Failed to restore this scope");
		this.name = "ScopeRestoreError";
		this.failures = failures;
	}
}

type PersistBoot = {
	type: typeof PERSIST;
	register: (key: string) => void;
	rehydrate: (key: string, payload: unknown, err?: unknown) => void;
};

type HostStore = {
	dispatch: (action: unknown) => unknown;
};

type BootReport = {
	key: string;
	payload: unknown;
	error?: unknown;
};


export function createScopeHost<Session extends ScopeSession, R extends Reducer>(
	createScopedReducer: (context: Session & { storage: Storage }) => ScopedReducerBundle<R>,
	storage: Storage,
) {
	type ScopedState = ReturnType<R>;
	type ScopedHostState = ScopedState | null;
	let activeReducer: R | null = null;
	let activeScopeId: string | null = null;
	let pendingCommit: ScopedHostState = null;
	let queue: Promise<void> = Promise.resolve();

	const reducer: Reducer<ScopedHostState> = (state = null, action) => {
		if (scopeCommitted.match(action)) return pendingCommit;
		if (scopeCleared.match(action)) return null;
		if (!activeReducer || state === null) return state ?? null;
		return activeReducer(state, action);
	};

	function boot(
		stagingReducer: R,
		persistKeys: readonly string[],
	): Promise<{ initialState: ScopedState | undefined; reports: BootReport[]; failures: ScopeRehydrateFailure[] }> {
		const pending = new Set(persistKeys);
		const reports: BootReport[] = [];
		let initialState: ScopedState | undefined;
		return new Promise((resolve, reject) => {
			const persistAction: PersistBoot = {
				type: PERSIST,
				register() {
					return undefined;
				},
				rehydrate(key, payload, err) {
					if (!pending.has(key)) return;
					pending.delete(key);
					reports.push(err == null ? { key, payload } : { key, payload, error: err });
					if (pending.size > 0) return;
					const failures = reports.flatMap((report) => (
						report.error === undefined ? [] : [{ key: report.key, error: report.error }]
					));
					// Defer REHYDRATE until after commit guards pass so an aborted mount
					// cannot schedule a Redux Persist write over newer target storage.
					resolve({ initialState, reports, failures });
				},
			};
			try {
				initialState = stagingReducer(undefined, persistAction) as ScopedState | undefined;
			} catch (error) {
				reject(error);
			}
		});
	}

	function rehydrateWithoutWriteback(
		scopedReducer: R,
		initialState: ScopedState | undefined,
		reports: readonly BootReport[],
	): ScopedState {
		// Pause persistReducer during REHYDRATE so committing staged state never
		// schedules an automatic writeback over newer data written in the meantime.
		let nextState = scopedReducer(initialState, { type: PAUSE } as never) as ScopedState;
		for (const report of reports) {
			nextState = scopedReducer(nextState, {
				type: REHYDRATE,
				key: report.key,
				payload: report.payload,
				err: undefined,
			} as never) as ScopedState;
		}
		// Resume persistence so subsequent user mutations persist normally.
		return scopedReducer(nextState, {
			type: PERSIST,
			register() {
				return undefined;
			},
			rehydrate() {
				return undefined;
			},
		} as never) as ScopedState;
	}

	async function stageScope(session: Session) {
		const scoped = createScopedReducer({ ...session, storage });
		const staged = await boot(scoped.reducer, scoped.persistKeys);
		if (staged.failures.length > 0) throw new ScopeRestoreError(staged.failures);
		return { scoped, staged };
	}

	async function mountInternal(
		store: HostStore,
		persistor: Persistor,
		session: Session,
		options?: ScopeMountOptions,
	) {
		if (session.scopeId.trim() === "") throw new Error("A scope id is required");
		if (session.scopeId === activeScopeId) return;
		if (activeReducer) await persistor.flush().catch(() => { });

		let { scoped, staged } = await stageScope(session);

		const clearActive = () => clearActiveScope(store);

		let ranBeforeCommit = false;
		if (options?.beforeCommit) {
			await options.beforeCommit({ clearActiveScope: clearActive });
			ranBeforeCommit = true;
		}

		let committedState: ScopedState;
		try {
			options?.assertCommit?.();
			if (ranBeforeCommit) {
				// Re-stage after teardown using Redux Persist's own read/timeout path so
				// saves that landed during beforeCommit are loaded into memory before commit.
				({ scoped, staged } = await stageScope(session));
				options?.assertCommit?.();
			}
			committedState = rehydrateWithoutWriteback(
				scoped.reducer,
				staged.initialState,
				staged.reports,
			);
		} catch (error) {
			if (ranBeforeCommit) {
				clearActive();
			}
			throw error;
		}

		activeReducer = scoped.reducer;
		pendingCommit = committedState as ScopedHostState;
		activeScopeId = session.scopeId;
		store.dispatch(scopeCommitted());
	}

	function clearActiveScope(store: HostStore) {
		activeReducer = null;
		pendingCommit = null;
		activeScopeId = null;
		store.dispatch(scopeCleared());
	}

	async function clearIfActiveInternal(
		store: HostStore,
		scopeId: string,
		beforeClear?: () => Promise<boolean> | boolean,
	): Promise<boolean> {
		if (activeScopeId !== scopeId) return false;
		if (beforeClear) {
			let shouldClear: boolean;
			try {
				shouldClear = await beforeClear();
			} catch (error) {
				clearActiveScope(store);
				throw error;
			}
			if (!shouldClear || activeScopeId !== scopeId) return false;
		}
		clearActiveScope(store);
		return true;
	}

	function mount(
		store: HostStore,
		persistor: Persistor,
		session: Session,
		options?: ScopeMountOptions,
	) {
		const run = queue.then(() => mountInternal(store, persistor, session, options));
		queue = run.then(() => undefined, () => undefined);
		return run;
	}

	function clearIfActive(
		store: HostStore,
		scopeId: string,
		beforeClear?: () => Promise<boolean> | boolean,
	) {
		const run = queue.then(() => clearIfActiveInternal(store, scopeId, beforeClear));
		queue = run.then(() => undefined, () => undefined);
		return run;
	}

	return { reducer, mount, clearIfActive };
}
