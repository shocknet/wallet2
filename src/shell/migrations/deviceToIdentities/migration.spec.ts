import { bytesToHex } from "@noble/hashes/utils";
import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import type { TokensData } from "sanctum-sdk";
import { createSanctumDK } from "sanctum-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SANCTUM_ACCESS_TOKEN_STORAGE_KEY } from "@/constants";
import { getExtentionsWithRetries } from "@/lib/nip07Extension";
import { fetchNip78Event } from "@/State/identitiesRegistry/helpers/nostr";
import { fetchLegacyRemoteSources } from "@/shell/migrations/deviceToIdentities";
import { IdentityType } from "@/State/identitiesRegistry/types";
import type { AppThunkDispatch } from "@/State/store/store";
import { makeTestStore, type TestStore } from "@tests/support/testStore";
import { DeviceToIdentitiesMigrationError } from "./errors";
import { runDeviceToIdentitiesMigration } from "./migration";
import {
	SanctumLegacyUpgradeRefusedError,
	upgradeLegacySanctumAccessToken,
} from "./sanctumUpgrade";

vi.mock("@/State/identitiesRegistry/helpers/nostr", () => ({
	fetchNip78Event: vi.fn(async () => ""),
}));

vi.mock("@/shell/migrations/deviceToIdentities/legacySources/legacyBackups", () => ({
	fetchLegacyRemoteSources: vi.fn(async () => []),
	legacySourcesFromBackupDocument: vi.fn(() => []),
}));

vi.mock("@/lib/nip07Extension", () => ({
	getExtentionsWithRetries: vi.fn(async () => null),
}));

vi.mock("./sanctumUpgrade", () => ({
	upgradeLegacySanctumAccessToken: vi.fn(),
	SanctumLegacyUpgradeRefusedError: class SanctumLegacyUpgradeRefusedError extends Error {
		readonly name = "SanctumLegacyUpgradeRefusedError";
	},
}));

vi.mock("sanctum-sdk", () => ({
	createSanctumDK: vi.fn(),
}));

const upgradeLegacySanctumAccessTokenMock = vi.mocked(upgradeLegacySanctumAccessToken);
const getExtentionsWithRetriesMock = vi.mocked(getExtentionsWithRetries);
const createSanctumDKMock = vi.mocked(createSanctumDK);
const fetchNip78EventMock = vi.mocked(fetchNip78Event);
const fetchLegacyRemoteSourcesMock = vi.mocked(fetchLegacyRemoteSources);

const relay = "wss://relay.shock.network";

function keyPair() {
	const secret = generateSecretKey();
	return {
		privateKey: bytesToHex(secret),
		publicKey: getPublicKey(secret),
	};
}

const lightningPub = keyPair();
const sourceKeys = keyPair();
const deviceKeys = keyPair();
const sanctumKeys = keyPair();
const extensionKeys = keyPair();

const tokens: TokensData = {
	access_token: "access",
	account_identifier: "account",
	expires_at: 1,
	identifier: "id",
	refresh_expires_at: 2,
	refresh_token: "refresh",
};

function paySource(keys?: { privateKey: string; publicKey: string }) {
	return {
		pasteField: nip19.nprofileEncode({
			pubkey: lightningPub.publicKey,
			relays: [relay],
		}),
		label: "Bootstrap Node",
		...(keys ? { keys } : {}),
	};
}

function storePayTo(sources: unknown[]) {
	localStorage.setItem("payTo", JSON.stringify(sources));
}

function subscribe(kind: "sanctum" | "extension") {
	localStorage.setItem("backupState", JSON.stringify({
		subbedToBackUp: true,
		usingSanctum: kind === "sanctum",
		usingExtension: kind === "extension",
	}));
}

function extension(pubkey: string) {
	const calls = {
		encrypt: async () => "ciphertext",
		decrypt: async () => "plaintext",
	};
	return {
		getPublicKey: async () => pubkey,
		getRelays: async () => ({ [relay]: { read: true, write: true } }),
		signEvent: async () => { throw new Error("unused"); },
		nip44: calls,
		nip04: calls,
	};
}

let store: TestStore;
let dispatch: AppThunkDispatch;

function registered() {
	return Object.values(store.getState().identitiesRegistry.entities);
}

beforeEach(() => {
	localStorage.clear();
	store = makeTestStore().store;
	dispatch = store.dispatch as unknown as AppThunkDispatch;
	upgradeLegacySanctumAccessTokenMock.mockReset();
	upgradeLegacySanctumAccessTokenMock.mockResolvedValue(tokens);
	getExtentionsWithRetriesMock.mockReset();
	getExtentionsWithRetriesMock.mockResolvedValue(null);
	createSanctumDKMock.mockReset();
	createSanctumDKMock.mockImplementation((config) => ({
		api: {
			getPublicKey: async () => sanctumKeys.publicKey,
			encrypt: async () => "ciphertext",
			decrypt: async () => "plaintext",
			getRelays: async () => ({}),
			signEvent: async () => "{}",
		},
		session: {
			setTokenData: async (tokens: TokensData) => {
				await config.tokenDataAdapter?.setTokenData(tokens);
			},
		},
		events: { onReauthRequired: () => undefined },
		destroy: async () => undefined,
	}) as unknown as ReturnType<typeof createSanctumDK>);
	fetchNip78EventMock.mockReset();
	fetchNip78EventMock.mockResolvedValue("");
	fetchLegacyRemoteSourcesMock.mockReset();
	fetchLegacyRemoteSourcesMock.mockResolvedValue([]);
});

describe("runDeviceToIdentitiesMigration", () => {
	it("creates nothing when an identity is already registered", async () => {
		storePayTo([paySource(sourceKeys)]);
		await dispatch(runDeviceToIdentitiesMigration());
		storePayTo([paySource(keyPair())]);

		await expect(dispatch(runDeviceToIdentitiesMigration())).resolves.toEqual({ ok: true });

		expect(registered()).toHaveLength(1);
		expect(registered()[0]?.pendingSourceDocs).toHaveLength(1);
		expect(localStorage.getItem("payTo")).toBeNull();
	});

	it("creates nothing when there are no sources and no subscription", async () => {
		await expect(dispatch(runDeviceToIdentitiesMigration())).resolves.toEqual({ ok: true });

		expect(registered()).toEqual([]);
	});

	it("creates a local-key identity from local sources", async () => {
		storePayTo([paySource(sourceKeys)]);

		await expect(dispatch(runDeviceToIdentitiesMigration())).resolves.toEqual({ ok: true });

		expect(registered()).toHaveLength(1);
		expect(registered()[0]).toMatchObject({
			type: IdentityType.LOCAL_KEY,
			label: "My Nostr pair Identity",
		});
		expect(registered()[0]?.pendingSourceDocs).toEqual([
			expect.objectContaining({
				lpk: lightningPub.publicKey,
				keys: sourceKeys,
			}),
		]);
		expect(localStorage.getItem("payTo")).toBeNull();
	});

	it("uses the device key for a source that has none", async () => {
		localStorage.setItem("NOSTR_PRIVATE_KEY", deviceKeys.privateKey);
		storePayTo([paySource()]);

		await dispatch(runDeviceToIdentitiesMigration());

		expect(registered()[0]?.pendingSourceDocs).toEqual([
			expect.objectContaining({
				lpk: lightningPub.publicKey,
				keys: deviceKeys,
			}),
		]);
		expect(localStorage.getItem("NOSTR_PRIVATE_KEY")).toBeNull();
	});

	it("drops a keyless source when the device key is not hex", async () => {
		localStorage.setItem("NOSTR_PRIVATE_KEY", "not-a-key");
		storePayTo([paySource(sourceKeys), paySource()]);

		await expect(dispatch(runDeviceToIdentitiesMigration())).resolves.toEqual({ ok: true });

		expect(registered()[0]?.pendingSourceDocs).toEqual([
			expect.objectContaining({ keys: sourceKeys }),
		]);
	});

	it("treats a corrupt backup subscription as no subscription", async () => {
		localStorage.setItem("backupState", "not-json");
		storePayTo([paySource(sourceKeys)]);

		await expect(dispatch(runDeviceToIdentitiesMigration())).resolves.toEqual({ ok: true });

		expect(registered()[0]).toMatchObject({ type: IdentityType.LOCAL_KEY });
		expect(localStorage.getItem("backupState")).toBeNull();
		expect(localStorage.getItem("payTo")).toBeNull();
	});

	it("falls back to a local-key identity when Sanctum has no token", async () => {
		subscribe("sanctum");
		storePayTo([paySource(sourceKeys)]);

		await expect(dispatch(runDeviceToIdentitiesMigration())).resolves.toEqual({ ok: true });

		expect(localStorage.getItem("backupState")).toBeNull();
		expect(upgradeLegacySanctumAccessTokenMock).not.toHaveBeenCalled();
		expect(registered()[0]).toMatchObject({ type: IdentityType.LOCAL_KEY });
	});

	it("falls back to a local-key identity when Sanctum refuses the upgrade", async () => {
		subscribe("sanctum");
		localStorage.setItem(SANCTUM_ACCESS_TOKEN_STORAGE_KEY, "legacy-token");
		storePayTo([paySource(sourceKeys)]);
		upgradeLegacySanctumAccessTokenMock.mockRejectedValue(new SanctumLegacyUpgradeRefusedError("refused"));

		await expect(dispatch(runDeviceToIdentitiesMigration())).resolves.toEqual({ ok: true });

		expect(localStorage.getItem("backupState")).toBeNull();
		expect(registered()[0]).toMatchObject({ type: IdentityType.LOCAL_KEY });
	});

	it("stops when Sanctum cannot be reached", async () => {
		subscribe("sanctum");
		localStorage.setItem(SANCTUM_ACCESS_TOKEN_STORAGE_KEY, "legacy-token");
		storePayTo([paySource(sourceKeys)]);
		upgradeLegacySanctumAccessTokenMock.mockRejectedValue(new DeviceToIdentitiesMigrationError(
			"Could not reach Sanctum",
			"Could not reach Sanctum to upgrade your access token.",
		));

		await expect(dispatch(runDeviceToIdentitiesMigration())).resolves.toMatchObject({
			ok: false,
			failure: {
				migration: "device-to-identities-migration",
				title: "Could not reach Sanctum",
			},
		});
		expect(localStorage.getItem("backupState")).not.toBeNull();
		expect(localStorage.getItem("payTo")).not.toBeNull();
		expect(localStorage.getItem(SANCTUM_ACCESS_TOKEN_STORAGE_KEY)).toBe("legacy-token");
		expect(registered()).toEqual([]);
	});

	it("creates a Sanctum identity when the upgrade succeeds", async () => {
		localStorage.setItem("backupState", JSON.stringify({
			version: 1,
			data: { subbedToBackUp: true, usingSanctum: true, usingExtension: false },
		}));
		localStorage.setItem(SANCTUM_ACCESS_TOKEN_STORAGE_KEY, "legacy-token");
		storePayTo([paySource(sourceKeys)]);

		await expect(dispatch(runDeviceToIdentitiesMigration())).resolves.toEqual({ ok: true });

		expect(localStorage.getItem("backupState")).toBeNull();
		expect(localStorage.getItem("payTo")).toBeNull();
		expect(localStorage.getItem(SANCTUM_ACCESS_TOKEN_STORAGE_KEY)).toBeNull();
		expect(upgradeLegacySanctumAccessTokenMock).toHaveBeenCalledWith("legacy-token");
		expect(registered()[0]).toMatchObject({
			type: IdentityType.SANCTUM,
			pubkey: sanctumKeys.publicKey,
			label: "My Sanctum Identity",
		});
		expect(registered()[0]?.pendingSourceDocs).toEqual([
			expect.objectContaining({ keys: sourceKeys }),
		]);
	});

	it("stops when no Nostr extension is available", async () => {
		subscribe("extension");
		storePayTo([paySource(sourceKeys)]);

		await expect(dispatch(runDeviceToIdentitiesMigration())).resolves.toMatchObject({
			ok: false,
			failure: {
				title: "Nostr extension not found",
				message: "This wallet was backing up through a Nostr browser extension, and that extension is not available now.",
			},
		});
		expect(localStorage.getItem("backupState")).not.toBeNull();
		expect(localStorage.getItem("payTo")).not.toBeNull();
		expect(registered()).toEqual([]);
	});

	it("stops when the extension returns no public key", async () => {
		subscribe("extension");
		storePayTo([paySource(sourceKeys)]);
		getExtentionsWithRetriesMock.mockResolvedValue(extension("not-a-key"));

		await expect(dispatch(runDeviceToIdentitiesMigration())).resolves.toMatchObject({
			ok: false,
			failure: {
				title: "Nostr extension account unavailable",
				message: "This wallet was backing up through a Nostr browser extension, and that extension did not return an account.",
			},
		});
		expect(registered()).toEqual([]);
	});

	it("creates an extension identity when the extension is ready", async () => {
		subscribe("extension");
		storePayTo([paySource(sourceKeys)]);
		getExtentionsWithRetriesMock.mockResolvedValue(extension(extensionKeys.publicKey));

		await expect(dispatch(runDeviceToIdentitiesMigration())).resolves.toEqual({ ok: true });

		expect(localStorage.getItem("backupState")).toBeNull();
		expect(localStorage.getItem("payTo")).toBeNull();
		expect(registered()[0]).toMatchObject({
			type: IdentityType.NIP07,
			pubkey: extensionKeys.publicKey,
			label: "My Nostr Extension Identity",
		});
		expect(registered()[0]?.pendingSourceDocs).toEqual([
			expect.objectContaining({ keys: sourceKeys }),
		]);
	});
});
