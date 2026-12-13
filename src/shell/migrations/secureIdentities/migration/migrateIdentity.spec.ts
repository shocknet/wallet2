import { bytesToHex } from "@noble/hashes/utils";
import { generateSecretKey, getPublicKey } from "nostr-tools";
import type { TokensData } from "sanctum-sdk";
import { createSanctumDK } from "sanctum-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getExtentionsWithRetries } from "@/lib/nip07Extension";
import { sanctumTokensStorageKey } from "@/State/identitiesRegistry/helpers/secureSecrets";
import { IdentityType } from "@/State/identitiesRegistry/types";
import { persistor, type AppThunkDispatch } from "@/State/store/store";
import { makeTestStore, type TestStore } from "@tests/support/testStore";
import {
	DeviceToIdentitiesMigrationError,
	SanctumLegacyUpgradeRefusedError,
	upgradeLegacySanctumAccessToken,
} from "@/shell/migrations/deviceToIdentities";
import { getNostrExtensionIdentityApi } from "@/State/identitiesRegistry/helpers/identityNostrApi";
import { SECURE_IDENTITIES_PENDING_V0_KEY } from "../resume/pendingBag";
import type { IdentityV0 } from "../identityV0";
import { migrationJournalStorageKey } from "./journal";
import { migratePendingIdentity } from "./migrateIdentity";

const encrypt = vi.fn(async (_pubkey: string, plaintext: string) => `wrapped:${plaintext}`);

const { storage, gate } = vi.hoisted(() => ({
	storage: new Map<string, string>(),
	gate: { failPersistWrites: false },
}));

vi.mock("@/storage/redux-persist-ionic-storage-adapter", () => ({
	default: {
		getItem: async (key: string) => storage.get(key) ?? null,
		setItem: async (key: string, value: string) => {
			if (gate.failPersistWrites && key.startsWith("persist:")) {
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

vi.mock("@/lib/nip07Extension", () => ({
	getExtentionsWithRetries: vi.fn(async () => null),
}));

vi.mock("sanctum-sdk", () => ({
	createSanctumDK: vi.fn(),
}));

vi.mock("@/shell/migrations/deviceToIdentities", () => ({
	upgradeLegacySanctumAccessToken: vi.fn(),
	SanctumLegacyUpgradeRefusedError: class SanctumLegacyUpgradeRefusedError extends Error {
		readonly name = "SanctumLegacyUpgradeRefusedError";
	},
	DeviceToIdentitiesMigrationError: class DeviceToIdentitiesMigrationError extends Error {
		readonly name = "DeviceToIdentitiesMigrationError";
		constructor(
			readonly title: string,
			message: string,
			readonly detail?: string,
		) {
			super(message);
		}
	},
}));

const upgradeLegacySanctumAccessTokenMock = vi.mocked(upgradeLegacySanctumAccessToken);
const createSanctumDKMock = vi.mocked(createSanctumDK);
const getExtentionsWithRetriesMock = vi.mocked(getExtentionsWithRetries);
const getNostrExtensionIdentityApiMock = vi.mocked(getNostrExtensionIdentityApi);

const tokens: TokensData = {
	access_token: "access",
	account_identifier: "account",
	expires_at: 1,
	identifier: "id",
	refresh_expires_at: 2,
	refresh_token: "refresh",
};

function keyPair() {
	const secret = generateSecretKey();
	return {
		privateKey: bytesToHex(secret),
		publicKey: getPublicKey(secret),
	};
}

const keys = keyPair();
const topicId = "topic-1";
const sourceId = "source-1";

function localIdentity(): IdentityV0 {
	return {
		type: IdentityType.LOCAL_KEY,
		pubkey: keys.publicKey,
		label: "Mine",
		createdAt: 1,
		privkey: keys.privateKey,
		relays: ["wss://relay.shock.network"],
	};
}

function sourcesSlice() {
	return JSON.stringify({
		metadata: {
			entities: {
				[sourceId]: { id: sourceId, topicId },
			},
		},
	});
}

function seedBag(identity: IdentityV0) {
	storage.set(SECURE_IDENTITIES_PENDING_V0_KEY, JSON.stringify([identity]));
}

function sourcesKey() {
	return `persist:__sources@${keys.publicKey}`;
}

async function migrate(store: TestStore) {
	await migratePendingIdentity(
		localIdentity(),
		store.dispatch as AppThunkDispatch,
	);
}

beforeEach(() => {
	storage.clear();
	encrypt.mockClear();
	gate.failPersistWrites = false;
	vi.restoreAllMocks();
	vi.spyOn(persistor, "flush").mockResolvedValue(undefined as never);
});

describe("migratePendingIdentity", () => {
	it("keeps the data key when encryption fails and reuses it on the next try", async () => {
		seedBag(localIdentity());
		storage.set(sourcesKey(), sourcesSlice());
		gate.failPersistWrites = true;
		const { store } = makeTestStore();

		await expect(migrate(store)).rejects.toThrow("encrypt failed");

		const journalKey = migrationJournalStorageKey(keys.publicKey);
		expect(storage.has(journalKey)).toBe(true);
		expect(storage.has(SECURE_IDENTITIES_PENDING_V0_KEY)).toBe(true);
		expect(store.getState().identitiesRegistry.entities[keys.publicKey]).toBeUndefined();
		expect(persistor.flush).not.toHaveBeenCalled();
		expect(encrypt).toHaveBeenCalledOnce();

		gate.failPersistWrites = false;
		await migrate(store);

		const stored = store.getState().identitiesRegistry.entities[keys.publicKey];
		expect(stored?.wrappedDataKey).toMatchObject({
			storage: "inline",
			wrappedDataKeyCiphertext: expect.stringMatching(/^wrapped:/),
		});
		expect(store.getState().identitiesRegistry.topicIndexById[topicId]).toEqual({
			identityId: keys.publicKey,
			sourceId,
		});
		expect(encrypt).toHaveBeenCalledOnce();
		expect(persistor.flush).toHaveBeenCalledOnce();
		expect(storage.has(journalKey)).toBe(false);
		expect(storage.has(SECURE_IDENTITIES_PENDING_V0_KEY)).toBe(false);
	});

	it("offers drop when the local private key does not match the profile", async () => {
		const identity: IdentityV0 = {
			...localIdentity(),
			pubkey: "ab".repeat(32),
		};
		seedBag(identity);
		const { store } = makeTestStore();

		await expect(migratePendingIdentity(identity, store.dispatch as AppThunkDispatch))
			.rejects.toMatchObject({
				title: "Local key does not match this profile",
				repairActions: ["drop"],
			});

		expect(encrypt).not.toHaveBeenCalled();
		expect(storage.has(migrationJournalStorageKey(identity.pubkey))).toBe(false);
		expect(storage.has(SECURE_IDENTITIES_PENDING_V0_KEY)).toBe(true);
	});

	it("upgrades a Sanctum access token once and reuses the stored session", async () => {
		const identity = sanctumIdentity();
		seedBag(identity);
		storage.set(sourcesKeyFor(identity.pubkey), sourcesSlice());
		upgradeLegacySanctumAccessTokenMock.mockResolvedValue(tokens);
		sanctumSdk(identity.pubkey);
		gate.failPersistWrites = true;
		const { store } = makeTestStore();
		const dispatch = store.dispatch as AppThunkDispatch;

		await expect(migratePendingIdentity(identity, dispatch)).rejects.toThrow("encrypt failed");

		expect(upgradeLegacySanctumAccessTokenMock).toHaveBeenCalledOnce();
		expect(storage.has(sanctumTokensStorageKey(identity.pubkey))).toBe(true);
		expect(storage.has(migrationJournalStorageKey(identity.pubkey))).toBe(true);
		expect(storage.has(SECURE_IDENTITIES_PENDING_V0_KEY)).toBe(true);

		gate.failPersistWrites = false;
		await migratePendingIdentity(identity, dispatch);

		expect(upgradeLegacySanctumAccessTokenMock).toHaveBeenCalledOnce();
		expect(store.getState().identitiesRegistry.entities[identity.pubkey]?.wrappedDataKey).toMatchObject({
			wrappedDataKeyCiphertext: expect.stringMatching(/^session:/),
		});
		expect(storage.has(SECURE_IDENTITIES_PENDING_V0_KEY)).toBe(false);
	});

	it("offers drop when Sanctum refuses the upgrade", async () => {
		const identity = sanctumIdentity();
		seedBag(identity);
		upgradeLegacySanctumAccessTokenMock.mockRejectedValue(
			new SanctumLegacyUpgradeRefusedError("token spent"),
		);
		const { store } = makeTestStore();

		await expect(migratePendingIdentity(identity, store.dispatch as AppThunkDispatch))
			.rejects.toMatchObject({
				title: "Could not upgrade Sanctum access",
				message: "token spent",
				repairActions: ["drop"],
			});

		expect(storage.has(sanctumTokensStorageKey(identity.pubkey))).toBe(false);
		expect(storage.has(SECURE_IDENTITIES_PENDING_V0_KEY)).toBe(true);
	});

	it("offers retry when Sanctum cannot be reached", async () => {
		const identity = sanctumIdentity();
		seedBag(identity);
		upgradeLegacySanctumAccessTokenMock.mockRejectedValue(
			new DeviceToIdentitiesMigrationError(
				"Could not reach Sanctum",
				"Sanctum could not be reached.",
			),
		);
		const { store } = makeTestStore();

		await expect(migratePendingIdentity(identity, store.dispatch as AppThunkDispatch))
			.rejects.toMatchObject({
				title: "Could not reach Sanctum",
				repairActions: ["retry"],
			});
		expect(storage.has(SECURE_IDENTITIES_PENDING_V0_KEY)).toBe(true);
	});

	it("wraps with Sanctum tokens that are already stored", async () => {
		const identity = sanctumIdentity();
		seedBag(identity);
		storage.set(sanctumTokensStorageKey(identity.pubkey), JSON.stringify(tokens));
		sanctumSdk(identity.pubkey);
		const { store } = makeTestStore();

		await migratePendingIdentity(identity, store.dispatch as AppThunkDispatch);

		expect(upgradeLegacySanctumAccessTokenMock).not.toHaveBeenCalled();
		expect(store.getState().identitiesRegistry.entities[identity.pubkey]?.wrappedDataKey).toMatchObject({
			wrappedDataKeyCiphertext: expect.stringMatching(/^session:/),
		});
	});

	it("offers retry when no Nostr extension is available", async () => {
		const identity = extensionIdentity(keys.publicKey);
		seedBag(identity);
		getExtentionsWithRetriesMock.mockResolvedValue(null);
		const { store } = makeTestStore();

		await expect(migratePendingIdentity(identity, store.dispatch as AppThunkDispatch))
			.rejects.toMatchObject({
				title: "Nostr extension not available",
				repairActions: ["retry"],
			});
		expect(storage.has(SECURE_IDENTITIES_PENDING_V0_KEY)).toBe(true);
	});

	it("offers retry and drop when the extension account does not match", async () => {
		const identity = extensionIdentity(keys.publicKey);
		seedBag(identity);
		getExtentionsWithRetriesMock.mockResolvedValue({} as never);
		getNostrExtensionIdentityApiMock.mockResolvedValue({
			getPublicKey: async () => "ab".repeat(32),
		} as never);
		const { store } = makeTestStore();

		await expect(migratePendingIdentity(identity, store.dispatch as AppThunkDispatch))
			.rejects.toMatchObject({
				title: "Extension profile mismatch",
				repairActions: ["retry", "drop"],
			});
		expect(storage.has(SECURE_IDENTITIES_PENDING_V0_KEY)).toBe(true);
	});
});

function sanctumIdentity(): IdentityV0 {
	return {
		type: IdentityType.SANCTUM,
		pubkey: keys.publicKey,
		label: "Sanctum",
		createdAt: 1,
		accessToken: "legacy-token",
	};
}

function extensionIdentity(pubkey: string): IdentityV0 {
	return {
		type: IdentityType.NIP07,
		pubkey,
		label: "Extension",
		createdAt: 1,
		relays: ["wss://relay.shock.network"],
	};
}

function sourcesKeyFor(pubkey: string) {
	return `persist:__sources@${pubkey}`;
}

function sanctumSdk(pubkey: string) {
	createSanctumDKMock.mockImplementation((config) => ({
		api: {
			getPublicKey: async () => pubkey,
			encrypt: async (_target: string, plaintext: string) => `session:${plaintext}`,
		},
		session: {
			setTokenData: async (tokens: TokensData) => {
				await config.tokenDataAdapter?.setTokenData(tokens);
			},
		},
		destroy: async () => undefined,
	}) as unknown as ReturnType<typeof createSanctumDK>);
}
