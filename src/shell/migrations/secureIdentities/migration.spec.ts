import { bytesToHex } from "@noble/hashes/utils";
import { generateSecretKey, getPublicKey } from "nostr-tools";
import { KEY_PREFIX } from "redux-persist";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isAesGcmEnvelope } from "@/lib/aesGcm";
import { identitiesRegistryActions } from "@/State/identitiesRegistry/slice";
import { IdentityType, type Identity } from "@/State/identitiesRegistry/types";
import { identityModule } from "@/State/scoped/backups/identity/slice";
import { sourcesModule } from "@/State/scoped/backups/sources/slice";
import { persistor, type AppThunkDispatch } from "@/State/store/store";
import { makeTestStore, type TestStore } from "@tests/support/testStore";
import type { IdentityV0 } from "./identityV0";
import { migrationJournalStorageKey } from "./migration/journal";
import {
	continueFreshAfterSecureIdentitiesFailure,
	runSecureIdentitiesMigration,
} from "./migration";
import { SECURE_IDENTITIES_PENDING_V0_KEY, readPendingV0Bag } from "./resume/pendingBag";

const encrypt = vi.fn(async (_pubkey: string, plaintext: string) => `wrapped:${plaintext}`);

const { storage, gate } = vi.hoisted(() => ({
	storage: new Map<string, string>(),
	gate: { failSliceFor: null as string | null },
}));

vi.mock("@/storage/redux-persist-ionic-storage-adapter", () => ({
	default: {
		getItem: async (key: string) => storage.get(key) ?? null,
		setItem: async (key: string, value: string) => {
			if (gate.failSliceFor && key.startsWith("persist:") && key.includes(gate.failSliceFor)) {
				throw new Error("encrypt failed");
			}
			storage.set(key, value);
		},
		removeItem: async (key: string) => {
			storage.delete(key);
		},
		keys: async () => [...storage.keys()],
	},
}));

vi.mock("@/State/identitiesRegistry/helpers/identityNostrApi", () => ({
	getLocalKeysIdentityApi: vi.fn(async () => ({ encrypt })),
	getNostrExtensionIdentityApi: vi.fn(),
}));

function keyPair() {
	const secret = generateSecretKey();
	return {
		privateKey: bytesToHex(secret),
		publicKey: getPublicKey(secret),
	};
}

const first = keyPair();
const second = keyPair();

function localIdentity(
	keys: { privateKey: string; publicKey: string },
	label = "Mine",
): IdentityV0 {
	return {
		type: IdentityType.LOCAL_KEY,
		pubkey: keys.publicKey,
		label,
		createdAt: 1,
		privkey: keys.privateKey,
		relays: ["wss://relay.shock.network"],
	};
}

function secureIdentity(pubkey: string): Identity {
	return {
		type: IdentityType.LOCAL_KEY,
		pubkey,
		label: "Secure",
		createdAt: 1,
		relays: [],
		wrappedDataKey: { storage: "inline", wrappedDataKeyCiphertext: "kept" },
		localSecret: { storage: "inline", privateKey: "cd".repeat(32) },
	};
}

function sliceKey(pubkey: string, sliceName: "identity" | "sources") {
	const persistKey = sliceName === "identity"
		? identityModule.persistKey(pubkey)
		: sourcesModule.persistKey(pubkey);
	return `${KEY_PREFIX}${persistKey}`;
}

function seedSlices(pubkey: string, topicId: string, sourceId: string) {
	storage.set(sliceKey(pubkey, "identity"), JSON.stringify({ label: "plain" }));
	storage.set(sliceKey(pubkey, "sources"), JSON.stringify({
		metadata: {
			entities: {
				[sourceId]: { id: sourceId, topicId },
			},
		},
	}));
}

function register(store: TestStore, identity: IdentityV0 | Identity) {
	store.dispatch(identitiesRegistryActions._upsertIdentity({
		identity: identity as Identity,
	}));
}

function run(store: TestStore) {
	return (store.dispatch as AppThunkDispatch)(runSecureIdentitiesMigration());
}

beforeEach(() => {
	storage.clear();
	gate.failSliceFor = null;
	encrypt.mockClear();
	vi.restoreAllMocks();
	vi.spyOn(persistor, "flush").mockResolvedValue(undefined as never);
});

describe("runSecureIdentitiesMigration", () => {
	it("does nothing when the registry is empty", async () => {
		const { store } = makeTestStore();

		await expect(run(store)).resolves.toEqual({ ok: true });

		expect(store.getState().identitiesRegistry.entities).toEqual({});
		expect(storage.size).toBe(0);
	});

	it("leaves a secure identity in place", async () => {
		const { store } = makeTestStore();
		register(store, secureIdentity(first.publicKey));

		await expect(run(store)).resolves.toEqual({ ok: true });

		expect(store.getState().identitiesRegistry.entities[first.publicKey]).toMatchObject({
			label: "Secure",
			wrappedDataKey: { wrappedDataKeyCiphertext: "kept" },
		});
		expect(storage.size).toBe(0);
		expect(encrypt).not.toHaveBeenCalled();
	});

	it("migrates one local identity and seals its slices", async () => {
		const identity = localIdentity(first);
		const { store } = makeTestStore();
		register(store, identity);
		seedSlices(identity.pubkey, "topic-1", "source-1");

		await expect(run(store)).resolves.toEqual({ ok: true });

		const stored = store.getState().identitiesRegistry.entities[identity.pubkey];
		expect(stored).toMatchObject({
			type: IdentityType.LOCAL_KEY,
			wrappedDataKey: {
				storage: "inline",
				wrappedDataKeyCiphertext: expect.stringMatching(/^wrapped:/),
			},
		});
		expect(stored).not.toHaveProperty("privkey");
		expect(isAesGcmEnvelope(JSON.parse(storage.get(sliceKey(identity.pubkey, "identity"))!))).toBe(true);
		expect(isAesGcmEnvelope(JSON.parse(storage.get(sliceKey(identity.pubkey, "sources"))!))).toBe(true);
		expect(store.getState().identitiesRegistry.topicIndexById["topic-1"]).toEqual({
			identityId: identity.pubkey,
			sourceId: "source-1",
		});
		expect(storage.has(SECURE_IDENTITIES_PENDING_V0_KEY)).toBe(false);
		expect(storage.has(migrationJournalStorageKey(identity.pubkey))).toBe(false);
	});

	it("stops at the second identity and resumes it with the same data key", async () => {
		const leading = localIdentity(first, "First");
		const failing = localIdentity(second, "Second");
		const { store } = makeTestStore();
		register(store, leading);
		register(store, failing);
		seedSlices(leading.pubkey, "topic-1", "source-1");
		seedSlices(failing.pubkey, "topic-2", "source-2");
		gate.failSliceFor = failing.pubkey;

		const failed = await run(store);

		expect(failed).toMatchObject({
			ok: false,
			failure: {
				pubkey: failing.pubkey,
				title: "Could not encrypt profile data",
				repairActions: ["retry", "drop"],
			},
		});
		const finished = store.getState().identitiesRegistry.entities[leading.pubkey];
		expect(finished?.wrappedDataKey).toMatchObject({
			wrappedDataKeyCiphertext: expect.stringMatching(/^wrapped:/),
		});
		expect(store.getState().identitiesRegistry.entities[failing.pubkey]).toBeUndefined();
		await expect(readPendingV0Bag()).resolves.toEqual([failing]);
		const journal = JSON.parse(storage.get(migrationJournalStorageKey(failing.pubkey))!);
		const wrappedBeforeRetry = finished && "wrappedDataKey" in finished
			&& finished.wrappedDataKey.storage === "inline"
			? finished.wrappedDataKey.wrappedDataKeyCiphertext
			: "";
		expect(encrypt).toHaveBeenCalledTimes(2);

		gate.failSliceFor = null;
		await expect(run(store)).resolves.toEqual({ ok: true });

		expect(store.getState().identitiesRegistry.entities[leading.pubkey]).toMatchObject({
			wrappedDataKey: { wrappedDataKeyCiphertext: wrappedBeforeRetry },
		});
		expect(store.getState().identitiesRegistry.entities[failing.pubkey]).toMatchObject({
			wrappedDataKey: { wrappedDataKeyCiphertext: `wrapped:${journal.dataKey}` },
		});
		expect(store.getState().identitiesRegistry.topicIndexById["topic-2"]).toEqual({
			identityId: failing.pubkey,
			sourceId: "source-2",
		});
		expect(encrypt).toHaveBeenCalledTimes(2);
		expect(storage.has(migrationJournalStorageKey(failing.pubkey))).toBe(false);
		expect(storage.has(SECURE_IDENTITIES_PENDING_V0_KEY)).toBe(false);
	});

	it("returns a retry when the bag cannot be read and leaves the registry alone", async () => {
		const identity = localIdentity(first);
		const { store } = makeTestStore();
		register(store, identity);
		storage.set(SECURE_IDENTITIES_PENDING_V0_KEY, "not-json");

		await expect(run(store)).resolves.toMatchObject({
			ok: false,
			failure: {
				title: "Identity upgrade failed",
				message: "The pending identity bag could not be read.",
				pubkey: "",
				repairActions: ["retry"],
			},
		});
		expect(store.getState().identitiesRegistry.entities[identity.pubkey]).toMatchObject({
			label: "Mine",
		});
		expect(storage.get(SECURE_IDENTITIES_PENDING_V0_KEY)).toBe("not-json");
	});

	it("drops the failing profile and then finishes the one that remains", async () => {
		const leading = localIdentity(first, "First");
		const failing = localIdentity(second, "Second");
		const { store } = makeTestStore();
		register(store, leading);
		register(store, failing);
		seedSlices(leading.pubkey, "topic-1", "source-1");
		seedSlices(failing.pubkey, "topic-2", "source-2");
		gate.failSliceFor = failing.pubkey;

		const failed = await run(store);
		expect(failed.ok).toBe(false);
		if (failed.ok) return;

		await continueFreshAfterSecureIdentitiesFailure(failed.failure);

		expect(storage.has(sliceKey(failing.pubkey, "identity"))).toBe(false);
		expect(storage.has(sliceKey(failing.pubkey, "sources"))).toBe(false);
		expect(storage.has(migrationJournalStorageKey(failing.pubkey))).toBe(false);
		expect(storage.has(SECURE_IDENTITIES_PENDING_V0_KEY)).toBe(false);

		const encryptCalls = encrypt.mock.calls.length;
		await expect(run(store)).resolves.toEqual({ ok: true });

		expect(store.getState().identitiesRegistry.entities[leading.pubkey]?.wrappedDataKey).toBeDefined();
		expect(store.getState().identitiesRegistry.entities[failing.pubkey]).toBeUndefined();
		expect(encrypt).toHaveBeenCalledTimes(encryptCalls);
	});
});
