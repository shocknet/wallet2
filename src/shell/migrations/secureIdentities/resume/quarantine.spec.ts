import { beforeEach, describe, expect, it, vi } from "vitest";
import { identitiesRegistryActions } from "@/State/identitiesRegistry/slice";
import { IdentityType, type Identity } from "@/State/identitiesRegistry/types";
import { persistor, type AppThunkDispatch, type RootState } from "@/State/store/store";
import { makeTestStore } from "@tests/support/testStore";
import type { IdentityV0 } from "../identityV0";
import { migrationJournalStorageKey } from "../migration/journal";
import {
	PendingV0BagUnreadableError,
	SECURE_IDENTITIES_PENDING_V0_KEY,
	readPendingV0Bag,
	removePendingV0Identity,
} from "./pendingBag";
import { quarantineInsecureIdentities } from "./quarantine";

const { storage } = vi.hoisted(() => ({
	storage: new Map<string, string>(),
}));

vi.mock("@/storage/redux-persist-ionic-storage-adapter", () => ({
	default: {
		getItem: async (key: string) => storage.get(key) ?? null,
		setItem: async (key: string, value: string) => {
			storage.set(key, value);
		},
		removeItem: async (key: string) => {
			storage.delete(key);
		},
		keys: async () => [...storage.keys()],
	},
}));

const pubkey = "11".repeat(32);
const otherPubkey = "22".repeat(32);

function localIdentity(id: string, label = "Mine"): IdentityV0 {
	return {
		type: IdentityType.LOCAL_KEY,
		pubkey: id,
		label,
		createdAt: 1,
		privkey: "ab".repeat(32),
		relays: ["wss://relay.shock.network"],
	};
}

function secureIdentity(id: string): Identity {
	return {
		type: IdentityType.LOCAL_KEY,
		pubkey: id,
		label: "Secure",
		createdAt: 1,
		relays: [],
		wrappedDataKey: { storage: "inline", wrappedDataKeyCiphertext: "wrapped" },
		localSecret: { storage: "inline", privateKey: "cd".repeat(32) },
	};
}

function seedBag(identities: IdentityV0[]) {
	storage.set(SECURE_IDENTITIES_PENDING_V0_KEY, JSON.stringify(identities));
}

beforeEach(() => {
	storage.clear();
	vi.restoreAllMocks();
	vi.spyOn(persistor, "flush").mockResolvedValue(undefined as never);
});

describe("pending bag", () => {
	it("returns an array as stored", async () => {
		const identity = localIdentity(pubkey);
		seedBag([identity]);

		await expect(readPendingV0Bag()).resolves.toEqual([identity]);
	});

	it("leaves an unreadable bag untouched", async () => {
		storage.set(SECURE_IDENTITIES_PENDING_V0_KEY, "not-json");

		await expect(readPendingV0Bag()).rejects.toBeInstanceOf(PendingV0BagUnreadableError);
		await expect(removePendingV0Identity(pubkey)).rejects.toBeInstanceOf(PendingV0BagUnreadableError);
		expect(storage.get(SECURE_IDENTITIES_PENDING_V0_KEY)).toBe("not-json");
	});

	it("keeps pendingSourceDocs on a version-0 identity", async () => {
		const identity = {
			...localIdentity(pubkey),
			pendingSourceDocs: [{ source_id: "source-1" }],
		};
		seedBag([identity]);

		await expect(readPendingV0Bag()).resolves.toEqual([identity]);
	});

	it("leaves a bag that does not match the identity schema untouched", async () => {
		const raw = JSON.stringify([{ pubkey: "not-a-key" }]);
		storage.set(SECURE_IDENTITIES_PENDING_V0_KEY, raw);

		await expect(readPendingV0Bag()).rejects.toBeInstanceOf(PendingV0BagUnreadableError);
		expect(storage.get(SECURE_IDENTITIES_PENDING_V0_KEY)).toBe(raw);
	});
});

describe("quarantineInsecureIdentities", () => {
	it("writes the bag before removing version-0 identities from the registry", async () => {
		const identity = localIdentity(pubkey);
		const { store } = makeTestStore();
		store.dispatch(identitiesRegistryActions._upsertIdentity({
			identity: identity as unknown as Identity,
		}));
		store.dispatch(identitiesRegistryActions.setLastActiveIdentityId({ pubkey }));
		vi.spyOn(storage, "set").mockImplementation(() => {
			throw new Error("bag write failed");
		});

		await expect(quarantine(store)).rejects.toThrow("bag write failed");

		expect(store.getState().identitiesRegistry.entities[pubkey]).toMatchObject({
			label: "Mine",
		});
		expect(store.getState().identitiesRegistry.lastActiveIdentityId).toBe(pubkey);
		expect(persistor.flush).not.toHaveBeenCalled();
	});

	it("keeps a secure identity in the registry and drops a version-0 one into the bag", async () => {
		const insecure = localIdentity(pubkey, "From registry");
		const secure = secureIdentity(otherPubkey);
		const alreadyBagged = localIdentity("33".repeat(32), "Already bagged");
		const alreadyMigrated = localIdentity(otherPubkey, "Finished copy");
		seedBag([
			localIdentity(pubkey, "Stale bag copy"),
			alreadyBagged,
			alreadyMigrated,
		]);
		storage.set(migrationJournalStorageKey(otherPubkey), JSON.stringify({
			dataKey: "done",
			wrappedDataKeyCiphertext: "done",
			topics: [],
		}));
		const { store } = makeTestStore();
		store.dispatch(identitiesRegistryActions._upsertIdentity({
			identity: insecure as unknown as Identity,
		}));
		store.dispatch(identitiesRegistryActions._upsertIdentity({ identity: secure }));
		store.dispatch(identitiesRegistryActions.setLastActiveIdentityId({ pubkey }));

		const pending = await quarantine(store);

		expect(pending).toEqual([
			localIdentity(pubkey, "From registry"),
			alreadyBagged,
		]);
		expect(storage.has(migrationJournalStorageKey(otherPubkey))).toBe(false);
		expect(store.getState().identitiesRegistry.entities[pubkey]).toBeUndefined();
		expect(store.getState().identitiesRegistry.entities[otherPubkey]).toMatchObject({
			label: "Secure",
		});
		expect(store.getState().identitiesRegistry.lastActiveIdentityId).toBeNull();
		expect(persistor.flush).toHaveBeenCalledOnce();
		await expect(readPendingV0Bag()).resolves.toEqual(pending);
	});

	it("deletes a journal whose profile is no longer in the bag", async () => {
		const pending = localIdentity(pubkey, "Still pending");
		const finished = "44".repeat(32);
		seedBag([pending]);
		storage.set(migrationJournalStorageKey(pubkey), JSON.stringify({
			dataKey: "keep",
			wrappedDataKeyCiphertext: "keep",
			topics: [],
		}));
		storage.set(migrationJournalStorageKey(finished), JSON.stringify({
			dataKey: "leftover",
			wrappedDataKeyCiphertext: "leftover",
			topics: [],
		}));
		const { store } = makeTestStore();

		await quarantine(store);

		expect(storage.has(migrationJournalStorageKey(pubkey))).toBe(true);
		expect(storage.has(migrationJournalStorageKey(finished))).toBe(false);
	});

	it("leaves journals in place when the pending bag fails the schema", async () => {
		const invalid = { ...localIdentity(pubkey), privkey: "not-a-key" };
		const { store } = makeTestStore();
		store.dispatch(identitiesRegistryActions._upsertIdentity({
			identity: invalid as unknown as Identity,
		}));
		storage.set(migrationJournalStorageKey(pubkey), JSON.stringify({
			dataKey: "keep",
			wrappedDataKeyCiphertext: "keep",
			topics: [],
		}));

		await expect(quarantine(store)).rejects.toBeInstanceOf(PendingV0BagUnreadableError);

		expect(storage.has(migrationJournalStorageKey(pubkey))).toBe(true);
		expect(store.getState().identitiesRegistry.entities[pubkey]).toMatchObject({
			label: "Mine",
		});
		expect(persistor.flush).not.toHaveBeenCalled();
	});

	it("leaves journals in place when the bag cannot be read", async () => {
		storage.set(SECURE_IDENTITIES_PENDING_V0_KEY, "not-json");
		storage.set(migrationJournalStorageKey(pubkey), JSON.stringify({
			dataKey: "keep",
			wrappedDataKeyCiphertext: "keep",
			topics: [],
		}));
		const { store } = makeTestStore();

		await expect(quarantine(store)).rejects.toBeInstanceOf(PendingV0BagUnreadableError);
		expect(storage.has(migrationJournalStorageKey(pubkey))).toBe(true);
		expect(storage.get(SECURE_IDENTITIES_PENDING_V0_KEY)).toBe("not-json");
	});
});

function quarantine(store: ReturnType<typeof makeTestStore>["store"]) {
	return quarantineInsecureIdentities(
		store.dispatch as AppThunkDispatch,
		store.getState as () => RootState,
	);
}
