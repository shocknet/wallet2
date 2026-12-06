import { configureStore } from "@reduxjs/toolkit";
import { persistStore } from "redux-persist";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TokensData } from "sanctum-sdk";
import { memoryStorage } from "@tests/support/memoryStorage";
import {
	createIdentitiesRegistryReducer,
	identitiesRegistryActions,
	identitiesRegistryPersistKey,
	omitSanctumReauthReasonTransform,
	type IdentitiesState,
} from "./slice";
import { IdentityType, type IdentitySanctum } from "./types";

const diskTokens = vi.hoisted(() => new Map<string, TokensData>());

vi.mock("./helpers/sanctumTokensStore", () => ({
	writeSanctumTokensIfNewer: vi.fn(async (pubkey: string, candidate: TokensData) => {
		const current = diskTokens.get(pubkey);
		if (current && current.expires_at >= candidate.expires_at) return;
		diskTokens.set(pubkey, candidate);
	}),
}));

const PUBKEY = "c".repeat(64);

function makeEntities(reauthReason?: string): IdentitiesState["entities"] {
	const sanctum: IdentitySanctum = {
		type: IdentityType.SANCTUM,
		pubkey: PUBKEY,
		label: "Sanctum",
		createdAt: 1,
		wrappedDataKey: { storage: "inline", wrappedDataKeyCiphertext: "ct" },
		...(reauthReason ? { reauthReason } : {}),
	};
	return { [PUBKEY]: sanctum };
}

function makeTokens(overrides: Partial<TokensData> = {}): TokensData {
	return {
		access_token: "access-1",
		refresh_token: "refresh-1",
		identifier: "user@example.com",
		account_identifier: "use...@example.com",
		expires_at: 2_000,
		refresh_expires_at: 20_000,
		...overrides,
	};
}

function serializePersistedRegistry(payload: {
	entities: Record<string, unknown>;
	ids: string[];
	version: number;
}): string {
	return JSON.stringify({
		ids: JSON.stringify(payload.ids),
		entities: JSON.stringify(payload.entities),
		topicIndexById: JSON.stringify({}),
		lastActiveIdentityId: JSON.stringify(payload.ids[0] ?? null),
		_persist: JSON.stringify({ version: payload.version, rehydrated: true }),
	});
}

async function bootRegistryStore(storage: ReturnType<typeof memoryStorage>) {
	const reducer = createIdentitiesRegistryReducer(storage);
	const store = configureStore({
		reducer: { identitiesRegistry: reducer },
		middleware: (getDefault) =>
			getDefault({ serializableCheck: false }),
	});
	const persistor = persistStore(store);
	await new Promise<void>((resolve) => {
		if (persistor.getState().bootstrapped) {
			resolve();
			return;
		}
		const unsub = persistor.subscribe(() => {
			if (persistor.getState().bootstrapped) {
				unsub();
				resolve();
			}
		});
	});
	return { store, persistor };
}

describe("omitSanctumReauthReasonTransform", () => {
	it("strips reauthReason before persisting (inbound)", () => {
		const persisted = omitSanctumReauthReasonTransform.in(
			makeEntities("REFRESH_TOKEN_EXPIRED"),
			"entities",
			{} as never,
		);
		const entry = persisted[PUBKEY];
		expect(entry?.type).toBe(IdentityType.SANCTUM);
		expect("reauthReason" in (entry ?? {})).toBe(false);
	});

	it("strips legacy persisted reauthReason on rehydration (outbound)", () => {
		const rehydrated = omitSanctumReauthReasonTransform.out(
			makeEntities("REFRESH_TOKEN_EXPIRED"),
			"entities",
			{} as never,
		);
		const entry = rehydrated[PUBKEY];
		expect(entry?.type).toBe(IdentityType.SANCTUM);
		expect("reauthReason" in (entry ?? {})).toBe(false);
	});
});

describe("identitiesRegistry redux-persist upgrade and rehydration", () => {
	beforeEach(() => {
		diskTokens.clear();
		vi.clearAllMocks();
	});

	it("migrates v0 web inline sanctumTokens to disk and preserves newer tokens already on disk", async () => {
		const olderInline = makeTokens({ expires_at: 1_000, refresh_token: "old-inline" });
		const storage = memoryStorage();
		await storage.setItem(
			`persist:${identitiesRegistryPersistKey}`,
			serializePersistedRegistry({
				ids: [PUBKEY],
				version: -1,
				entities: {
					[PUBKEY]: {
						type: IdentityType.SANCTUM,
						pubkey: PUBKEY,
						label: "Web Sanctum",
						createdAt: 1,
						wrappedDataKey: { storage: "inline", wrappedDataKeyCiphertext: "ct" },
						sanctumTokens: { storage: "inline", tokensData: olderInline },
					},
				},
			}),
		);

		const { store, persistor } = await bootRegistryStore(storage);
		const migrated = store.getState().identitiesRegistry.entities[PUBKEY];
		expect(migrated?.type).toBe(IdentityType.SANCTUM);
		expect("sanctumTokens" in (migrated ?? {})).toBe(false);
		expect(diskTokens.get(PUBKEY)?.refresh_token).toBe("old-inline");
		await persistor.flush();

		// Now simulate another v0 payload rehydrating when newer tokens are already on disk.
		const newerOnDisk = makeTokens({ expires_at: 9_000, refresh_token: "newer-disk" });
		diskTokens.set(PUBKEY, newerOnDisk);
		const storage2 = memoryStorage();
		await storage2.setItem(
			`persist:${identitiesRegistryPersistKey}`,
			serializePersistedRegistry({
				ids: [PUBKEY],
				version: -1,
				entities: {
					[PUBKEY]: {
						type: IdentityType.SANCTUM,
						pubkey: PUBKEY,
						label: "Web Sanctum",
						createdAt: 1,
						wrappedDataKey: { storage: "inline", wrappedDataKeyCiphertext: "ct" },
						sanctumTokens: { storage: "inline", tokensData: olderInline },
					},
				},
			}),
		);

		const boot2 = await bootRegistryStore(storage2);
		expect(diskTokens.get(PUBKEY)?.refresh_token).toBe("newer-disk");
		await boot2.persistor.flush();
	});

	it("migrates v0 native secure_ref entries cleanly without overwriting native secure storage", async () => {
		const existingNative = makeTokens({ expires_at: 5_000, refresh_token: "native-secure" });
		diskTokens.set(PUBKEY, existingNative);
		const storage = memoryStorage();
		await storage.setItem(
			`persist:${identitiesRegistryPersistKey}`,
			serializePersistedRegistry({
				ids: [PUBKEY],
				version: -1,
				entities: {
					[PUBKEY]: {
						type: IdentityType.SANCTUM,
						pubkey: PUBKEY,
						label: "Native Sanctum",
						createdAt: 1,
						wrappedDataKey: { storage: "secure_ref", wrappedDataKeyRef: "ref-1" },
						sanctumTokens: {
							storage: "secure_ref",
							sessionRef: `identity/sanctum-tokens/${PUBKEY}`,
						},
					},
				},
			}),
		);

		const { store, persistor } = await bootRegistryStore(storage);
		const migrated = store.getState().identitiesRegistry.entities[PUBKEY];
		expect(migrated?.type).toBe(IdentityType.SANCTUM);
		expect("sanctumTokens" in (migrated ?? {})).toBe(false);
		expect(diskTokens.get(PUBKEY)?.refresh_token).toBe("native-secure");
		await persistor.flush();
	});

	it("strips stale reauthReason on v1 rehydration and never persists new reauthReason writes", async () => {
		const storage = memoryStorage();
		await storage.setItem(
			`persist:${identitiesRegistryPersistKey}`,
			serializePersistedRegistry({
				ids: [PUBKEY],
				version: 1,
				entities: {
					[PUBKEY]: {
						type: IdentityType.SANCTUM,
						pubkey: PUBKEY,
						label: "Sanctum",
						createdAt: 1,
						wrappedDataKey: { storage: "inline", wrappedDataKeyCiphertext: "ct" },
						reauthReason: "REFRESH_TOKEN_EXPIRED",
					},
				},
			}),
		);

		const { store, persistor } = await bootRegistryStore(storage);
		const rehydrated = store.getState().identitiesRegistry.entities[PUBKEY];
		expect(rehydrated?.type === IdentityType.SANCTUM && rehydrated.reauthReason).toBeUndefined();

		store.dispatch(
			identitiesRegistryActions.markSanctumReauthRequired({
				pubkey: PUBKEY,
				reason: "GRANT_REVOKED",
			}),
		);
		await persistor.flush();

		const inMemory = store.getState().identitiesRegistry.entities[PUBKEY];
		expect(inMemory?.type === IdentityType.SANCTUM && inMemory.reauthReason).toBe("GRANT_REVOKED");

		const rawPersisted = await storage.getItem(`persist:${identitiesRegistryPersistKey}`);
		const parsedOuter = JSON.parse(rawPersisted ?? "{}") as { entities?: string };
		const parsedEntities = JSON.parse(parsedOuter.entities ?? "{}") as Record<
			string,
			Record<string, unknown>
		>;
		expect("reauthReason" in (parsedEntities[PUBKEY] ?? {})).toBe(false);
	});
});
