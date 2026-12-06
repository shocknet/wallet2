import { combineReducers, createListenerMiddleware, type Action } from "@reduxjs/toolkit";
import { bytesToHex } from "@noble/hashes/utils";
import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { addIdentityLifecycle } from "@/State/listeners/lifecycle/lifecycle";
import { identityModule, selectFiatCurrency } from "@/State/scoped/backups/identity/slice";
import { type AppScopedReducerContext } from "@/State/scope/createScopedReducer";
import type { ScopedRuntimeIdentity } from "@/shell/types";
import { createStore } from "@/State/store/createStore";
import type { AppThunkDispatch } from "@/State/store/store";
import { memoryStorage } from "@tests/support/memoryStorage";
import { generateAndWrapDataKey } from "../helpers/datakey";
import { getLocalKeysIdentityApi } from "../helpers/identityNostrApi";
import { identityDocDtag } from "../helpers/processDocs";
import { identitiesRegistryActions, identitiesRegistrySlice, selectActiveIdentity } from "../slice";
import { IdentityType, type IdentityKeys } from "../types";
import { appTag } from "@/Api/nostrHandler";
import { sourcesActions } from "@/State/scoped/backups/sources/slice";
import { StaleIdentitySwitchError, switchIdentity } from "./switchIdentity";

const mocks = vi.hoisted(() => ({
	resetClientsCluster: vi.fn(async () => undefined),
	clearSanctumIdentitySdk: vi.fn((_pubkey: string) => undefined),
	getNip78Event: vi.fn(async (
		_pubkey: string,
		_relays: string[],
		_dTag?: string,
	): Promise<{ content: string } | null> => null),
}));

vi.mock("@/State/store/store", () => ({
	default: {},
}));

vi.mock("@/Api/nostr", () => ({
	resetClientsCluster: () => mocks.resetClientsCluster(),
}));

vi.mock("@/Api/nostrHandler", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/Api/nostrHandler")>();
	return {
		...actual,
		getNip78Event: (pubkey: string, relayUrls: string[], dTag?: string) =>
			mocks.getNip78Event(pubkey, relayUrls, dTag),
	};
});

vi.mock("../helpers/sanctumIdentitySdkManager", () => ({
	clearSanctumIdentitySdk: (pubkey: string) => mocks.clearSanctumIdentitySdk(pubkey),
	getOrCreateSanctumIdentitySdk: () => {
		throw new Error("sanctum is not used in this spec");
	},
}));



type LocalIdentity = {
	registry: IdentityKeys;
	runtime: Extract<ScopedRuntimeIdentity, { type: IdentityType.LOCAL_KEY }>;
};

async function createLocalIdentity(label: string): Promise<LocalIdentity> {
	const secretKey = generateSecretKey();
	const privateKey = bytesToHex(secretKey);
	const pubkey = getPublicKey(secretKey);
	const relays = ["wss://relay.example"];
	const api = await getLocalKeysIdentityApi({ publicKey: pubkey, privateKey }, relays);
	const wrappedDataKeyCiphertext = await generateAndWrapDataKey(pubkey, api);
	return {
		registry: {
			type: IdentityType.LOCAL_KEY,
			pubkey,
			label,
			createdAt: 1,
			relays,
			wrappedDataKey: { storage: "inline", wrappedDataKeyCiphertext },
			localSecret: { storage: "inline", privateKey },
		},
		runtime: {
			type: IdentityType.LOCAL_KEY,
			pubkey,
			privateKey,
			relays,
			unlockedAtMs: 1,
		},
	};
}

function createWallet(identities: LocalIdentity[]) {
	const listenerMiddleware = createListenerMiddleware();
	const { store } = createStore({
		reducers: { identitiesRegistry: identitiesRegistrySlice.reducer },
		createScopedReducer: (context: AppScopedReducerContext) => ({
			reducer: combineReducers({
				identity: identityModule.createReducer(context),
				runtimeIdentity: (
					state: ScopedRuntimeIdentity = context.runtimeIdentity,
					_action: Action,
				) => state,
			}),
			persistKeys: [identityModule.persistKey(context.scopeId)],
		}),
		storage: memoryStorage(),
		prependMiddleware: [listenerMiddleware.middleware],
		appendMiddleware: [],
	});
	addIdentityLifecycle(
		listenerMiddleware.startListening.withTypes<ReturnType<typeof store.getState>, typeof store.dispatch>(),
		[],
	);
	for (const identity of identities) {
		store.dispatch(identitiesRegistryActions._createNewIdentity({ identity: identity.registry }));
	}

	// The thunk is typed against the app RootState; this store holds only the slices it reads.
	const dispatch = store.dispatch as unknown as AppThunkDispatch;

	return {
		switchTo: (identity: LocalIdentity, options?: { shouldCommit?: () => boolean }) =>
			dispatch(switchIdentity(identity.runtime, options)),
		registry: () => store.getState().identitiesRegistry,
		active: () => selectActiveIdentity(store.getState() as never),
		session: () => store.getState().scoped?.runtimeIdentity,
		draft: () => store.getState().scoped?.identity.draft,
		scoped: () => store.getState().scoped,
		fiatCurrency: () => selectFiatCurrency(store.getState() as never),
	};
}

let alice: LocalIdentity;
let bob: LocalIdentity;

beforeAll(async () => {
	alice = await createLocalIdentity("alice");
	bob = await createLocalIdentity("bob");
});

beforeEach(() => {
	vi.clearAllMocks();
	mocks.resetClientsCluster.mockResolvedValue(undefined);
	mocks.getNip78Event.mockResolvedValue(null);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

async function buildEncryptedLegacyBackup(identity: LocalIdentity): Promise<string> {
	const sourceSecret = generateSecretKey();
	const sourcePriv = bytesToHex(sourceSecret);
	const sourcePub = getPublicKey(sourceSecret);
	const nprofile = nip19.nprofileEncode({
		pubkey: sourcePub,
		relays: ["wss://relay.example"],
	});
	const api = await getLocalKeysIdentityApi(
		{ publicKey: identity.runtime.pubkey, privateKey: identity.runtime.privateKey },
		identity.runtime.relays,
	);
	return api.encrypt(
		identity.runtime.pubkey,
		JSON.stringify({
			payTo: JSON.stringify({
				version: 5,
				data: {
					sources: {
						[sourcePub]: {
							id: sourcePub,
							pasteField: nprofile,
							pubSource: true,
							label: "Alice Legacy",
							keys: { privateKey: sourcePriv, publicKey: sourcePub },
						},
					},
					order: [sourcePub],
				},
			}),
		}),
	);
}

describe("switchIdentity", () => {
	it("makes a registered identity active and mounts its identity doc", async () => {
		const wallet = createWallet([alice, bob]);

		await wallet.switchTo(alice);

		expect(wallet.active()).toEqual(alice.registry);
		expect(wallet.session()).toEqual(alice.runtime);
		expect(wallet.registry().lastActiveIdentityId).toBe(alice.runtime.pubkey);
		expect(wallet.draft()?.identity_pubkey).toBe(alice.runtime.pubkey);
	});

	it("does not tear down when nothing was active", async () => {
		const wallet = createWallet([alice, bob]);

		await wallet.switchTo(alice);

		expect(mocks.resetClientsCluster).not.toHaveBeenCalled();
		expect(mocks.clearSanctumIdentitySdk).not.toHaveBeenCalled();
	});

	it("does nothing when switching to the identity that is already active", async () => {
		const wallet = createWallet([alice, bob]);
		await wallet.switchTo(alice);
		vi.clearAllMocks();

		await wallet.switchTo(alice);

		expect(wallet.active()).toEqual(alice.registry);
		expect(wallet.session()).toEqual(alice.runtime);
		expect(mocks.resetClientsCluster).not.toHaveBeenCalled();

	});

	it("rejects an identity that is not in the registry", async () => {
		const wallet = createWallet([alice]);
		await wallet.switchTo(alice);
		vi.clearAllMocks();

		await expect(wallet.switchTo(bob)).rejects.toThrow(/does not exist/);

		expect(wallet.active()).toEqual(alice.registry);
		expect(wallet.session()).toEqual(alice.runtime);
		expect(wallet.registry().lastActiveIdentityId).toBe(alice.runtime.pubkey);
		expect(wallet.draft()?.identity_pubkey).toBe(alice.runtime.pubkey);
		expect(mocks.resetClientsCluster).not.toHaveBeenCalled();
	});

	it("tears down the active identity and switches to another registered identity", async () => {
		const wallet = createWallet([alice, bob]);
		await wallet.switchTo(alice);
		vi.clearAllMocks();
		mocks.resetClientsCluster.mockImplementation(async () => {
			expect(wallet.active()).toEqual(alice.registry);
			expect(wallet.session()).toEqual(alice.runtime);
		});

		await wallet.switchTo(bob);

		expect(mocks.resetClientsCluster).toHaveBeenCalledTimes(1);
		expect(mocks.clearSanctumIdentitySdk).not.toHaveBeenCalled();

		expect(wallet.active()).toEqual(bob.registry);
		expect(wallet.session()).toMatchObject({
			pubkey: bob.runtime.pubkey,
			privateKey: bob.runtime.privateKey,
		});
		expect(wallet.registry().lastActiveIdentityId).toBe(bob.runtime.pubkey);
		expect(wallet.draft()?.identity_pubkey).toBe(bob.runtime.pubkey);
	});

	it("writes a local identity doc when the remote doc is missing", async () => {
		const wallet = createWallet([alice]);

		await wallet.switchTo(alice);

		expect(wallet.draft()?.identity_pubkey).toBe(alice.runtime.pubkey);
		expect(mocks.getNip78Event).toHaveBeenCalledWith(alice.runtime.pubkey, alice.runtime.relays, identityDocDtag);
	});

	it("writes a local identity doc when a remote identity doc exists", async () => {
		const api = await getLocalKeysIdentityApi(
			{ publicKey: alice.runtime.pubkey, privateKey: alice.runtime.privateKey },
			alice.runtime.relays,
		);
		const content = await api.encrypt(alice.runtime.pubkey, "{\"doc\":true}");
		mocks.getNip78Event.mockImplementation(async (_pubkey, _relayUrls, dTag) => (
			dTag === identityDocDtag ? { content } : null
		));
		const wallet = createWallet([alice]);

		await wallet.switchTo(alice);

		expect(mocks.getNip78Event).toHaveBeenCalledTimes(1);
		expect(wallet.draft()?.identity_pubkey).toBe(alice.runtime.pubkey);
	});

	it("writes a local identity doc when the relay lookup fails", async () => {
		mocks.getNip78Event.mockRejectedValue(new Error("relay down"));
		const wallet = createWallet([alice]);

		await wallet.switchTo(alice);

		expect(wallet.draft()?.identity_pubkey).toBe(alice.runtime.pubkey);
	});

	it("aborts before tearing down or committing when shouldCommit becomes false", async () => {
		const wallet = createWallet([alice, bob]);
		await wallet.switchTo(alice);
		vi.clearAllMocks();

		await expect(
			wallet.switchTo(bob, { shouldCommit: () => false }),
		).rejects.toBeInstanceOf(StaleIdentitySwitchError);

		expect(mocks.resetClientsCluster).not.toHaveBeenCalled();
		expect(wallet.active()).toEqual(alice.registry);
		expect(wallet.session()).toEqual(alice.runtime);
		expect(wallet.registry().lastActiveIdentityId).toBe(alice.runtime.pubkey);
	});

	it("aborts cleanly when shouldCommit turns false during teardown and does not hang subsequent switches", async () => {
		const wallet = createWallet([alice, bob]);
		await wallet.switchTo(alice);
		vi.clearAllMocks();

		let current = true;
		mocks.resetClientsCluster.mockImplementationOnce(async () => {
			current = false;
		});

		await expect(
			wallet.switchTo(bob, { shouldCommit: () => current }),
		).rejects.toBeInstanceOf(StaleIdentitySwitchError);

		expect(wallet.active()).toBeNull();
		expect(wallet.session()).toBeUndefined();

		// Subsequent switches to either Bob or Alice must complete without hanging.
		await wallet.switchTo(bob);
		expect(wallet.active()).toEqual(bob.registry);
		expect(wallet.session()).toEqual(bob.runtime);

		await wallet.switchTo(alice);
		expect(wallet.active()).toEqual(alice.registry);
		expect(wallet.session()).toEqual(alice.runtime);
	});

	it("imports valid legacy remote backup sources when current, and blocks import when superseded", async () => {
		vi.stubGlobal("localStorage", {
			getItem: () => null,
			setItem: () => undefined,
			removeItem: () => undefined,
		});
		const encryptedLegacyBackup = await buildEncryptedLegacyBackup(alice);
		const createDraftSpy = vi.spyOn(sourcesActions, "_createDraftDoc");

		// Control check: the same fixture imports a source when the switch stays current.
		const controlWallet = createWallet([alice]);
		mocks.getNip78Event.mockImplementation((pubkey: string, _relays: string[], dTag?: string) => {
			if (pubkey === alice.runtime.pubkey && dTag === appTag) {
				return Promise.resolve({ content: encryptedLegacyBackup });
			}
			return Promise.resolve(null);
		});
		await controlWallet.switchTo(alice);
		expect(createDraftSpy).toHaveBeenCalledTimes(1);
		createDraftSpy.mockClear();

		// Superseded check: when Bob mounts before Alice's legacy lookup finishes, nothing imports.
		const wallet = createWallet([alice, bob]);
		let currentAlice = true;
		let finishLegacyLookup!: () => void;
		let legacyLookupStarted!: () => void;
		const onLegacyLookupStarted = new Promise<void>((resolve) => {
			legacyLookupStarted = resolve;
		});

		mocks.getNip78Event.mockImplementation((pubkey: string, _relays: string[], dTag?: string) => {
			if (pubkey === alice.runtime.pubkey && dTag === appTag) {
				legacyLookupStarted();
				return new Promise((resolve) => {
					finishLegacyLookup = () => resolve({ content: encryptedLegacyBackup });
				});
			}
			return Promise.resolve(null);
		});

		const pendingAlice = wallet.switchTo(alice, { shouldCommit: () => currentAlice });
		await onLegacyLookupStarted;

		currentAlice = false;
		await wallet.switchTo(bob);
		finishLegacyLookup();

		await expect(pendingAlice).rejects.toBeInstanceOf(StaleIdentitySwitchError);
		expect(createDraftSpy).not.toHaveBeenCalled();
		expect(wallet.active()).toEqual(bob.registry);
		expect(wallet.draft()?.identity_pubkey).toBe(bob.runtime.pubkey);
		expect(wallet.registry().lastActiveIdentityId).toBe(bob.runtime.pubkey);
		createDraftSpy.mockRestore();
	});

	it("keeps the departing profile mounted when re-selected while another switch is tearing it down", async () => {
		const wallet = createWallet([alice, bob]);
		await wallet.switchTo(alice);
		vi.clearAllMocks();
		mocks.resetClientsCluster.mockResolvedValue(undefined);

		let bobCurrent = true;
		let teardownStarted!: () => void;
		const onTeardownStarted = new Promise<void>((resolve) => {
			teardownStarted = resolve;
		});
		let releaseTeardown!: () => void;
		const gateTeardown = new Promise<void>((resolve) => {
			releaseTeardown = resolve;
		});

		mocks.resetClientsCluster.mockImplementationOnce(async () => {
			teardownStarted();
			await gateTeardown;
		});

		const pendingBob = wallet.switchTo(bob, { shouldCommit: () => bobCurrent });
		await onTeardownStarted;

		bobCurrent = false;
		const pendingAlice = wallet.switchTo(alice);
		releaseTeardown();

		await expect(pendingBob).rejects.toBeInstanceOf(StaleIdentitySwitchError);
		await pendingAlice;

		expect(wallet.active()).toEqual(alice.registry);
		expect(wallet.session()).toEqual(alice.runtime);
		expect(wallet.registry().lastActiveIdentityId).toBe(alice.runtime.pubkey);
	});

	it("clears the active scope if teardown throws after unloading listeners so the next switch does not hang", async () => {
		const wallet = createWallet([alice, bob]);
		await wallet.switchTo(alice);
		vi.clearAllMocks();

		mocks.resetClientsCluster
			.mockRejectedValueOnce(new Error("relay close failed"))
			.mockResolvedValue(undefined);

		await expect(wallet.switchTo(bob)).rejects.toThrow("relay close failed");
		expect(wallet.active()).toBeNull();

		await wallet.switchTo(bob);
		expect(wallet.active()).toEqual(bob.registry);
		expect(wallet.session()).toEqual(bob.runtime);
	});

	it("clears an uninitialized scope when superseded during initial doc lookup without a replacement mount", async () => {
		const wallet = createWallet([alice]);
		let lookupStarted!: () => void;
		const onLookupStarted = new Promise<void>((resolve) => {
			lookupStarted = resolve;
		});
		let releaseLookup!: () => void;
		const gateLookup = new Promise<void>((resolve) => {
			releaseLookup = resolve;
		});

		mocks.getNip78Event.mockImplementationOnce(async () => {
			lookupStarted();
			await gateLookup;
			return null;
		});

		let aliceCurrent = true;
		const firstLoad = wallet.switchTo(alice, { shouldCommit: () => aliceCurrent });
		await onLookupStarted;

		// While Alice's first lookup is paused, her scope is mounted with no identity doc yet.
		expect(wallet.draft()).toBeUndefined();
		expect(wallet.fiatCurrency()).toBe("USD");

		// Supersede Alice without mounting any replacement profile, then release the lookup.
		aliceCurrent = false;
		releaseLookup();

		await expect(firstLoad).rejects.toBeInstanceOf(StaleIdentitySwitchError);
		expect(wallet.active()).toBeNull();
		expect(wallet.scoped()).toBeNull();

		// Switching to Alice afterwards mounts and initializes her identity doc cleanly.
		await wallet.switchTo(alice);
		expect(wallet.active()).toEqual(alice.registry);
		expect(wallet.draft()?.identity_pubkey).toBe(alice.runtime.pubkey);
		expect(wallet.fiatCurrency()).toBe("USD");
	});

	it("does not let an older superseded load clear the shared uninitialized scope of a newer load for the same profile", async () => {
		const wallet = createWallet([alice]);
		let firstLookupStarted!: () => void;
		const onFirstLookupStarted = new Promise<void>((resolve) => {
			firstLookupStarted = resolve;
		});
		let releaseFirstLookup!: () => void;
		const gateFirstLookup = new Promise<void>((resolve) => {
			releaseFirstLookup = resolve;
		});

		let secondLookupStarted!: () => void;
		const onSecondLookupStarted = new Promise<void>((resolve) => {
			secondLookupStarted = resolve;
		});
		let releaseSecondLookup!: () => void;
		const gateSecondLookup = new Promise<void>((resolve) => {
			releaseSecondLookup = resolve;
		});

		mocks.getNip78Event
			.mockImplementationOnce(async () => {
				firstLookupStarted();
				await gateFirstLookup;
				return null;
			})
			.mockImplementationOnce(async () => {
				secondLookupStarted();
				await gateSecondLookup;
				return null;
			});

		let firstCurrent = true;
		const firstLoad = wallet.switchTo(alice, { shouldCommit: () => firstCurrent });
		await onFirstLookupStarted;

		// Supersede the first load and start a second load for Alice that reuses her mounted scope.
		firstCurrent = false;
		const secondLoad = wallet.switchTo(alice);
		await onSecondLookupStarted;

		// Release the stale first lookup while the second load is still reconciling (draft is still undefined).
		releaseFirstLookup();
		await expect(firstLoad).rejects.toBeInstanceOf(StaleIdentitySwitchError);

		// The shared scope for the active second load must remain mounted.
		expect(wallet.active()).toEqual(alice.registry);
		expect(wallet.scoped()).not.toBeNull();

		releaseSecondLookup();
		await secondLoad;
		expect(wallet.active()).toEqual(alice.registry);
		expect(wallet.draft()?.identity_pubkey).toBe(alice.runtime.pubkey);
	});
});

