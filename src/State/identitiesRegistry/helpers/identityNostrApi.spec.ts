import { configureStore } from "@reduxjs/toolkit";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorCode, type TokensData } from "sanctum-sdk";
import { identitiesRegistryActions, identitiesRegistrySlice } from "../slice";
import { IdentityType, type IdentitySanctum } from "../types";
import type { ScopedRuntimeIdentitySanctum } from "@/shell/types";

const PUBKEY = "b".repeat(64);

const sampleTokens: TokensData = {
	access_token: "access-1",
	refresh_token: "refresh-1",
	identifier: "user@example.com",
	account_identifier: "use...@example.com",
	expires_at: Date.now() + 3_600_000,
	refresh_expires_at: Date.now() + 86_400_000,
};

function makeStore(reauthReason?: string) {
	const s = configureStore({
		reducer: { identitiesRegistry: identitiesRegistrySlice.reducer },
	});
	const identity: IdentitySanctum = {
		type: IdentityType.SANCTUM,
		pubkey: PUBKEY,
		label: "Sanctum",
		createdAt: 1,
		wrappedDataKey: { storage: "inline", wrappedDataKeyCiphertext: "ct" },
		reauthReason,
	};
	s.dispatch(identitiesRegistryActions._createNewIdentity({ identity }));
	return s;
}

const mocks = vi.hoisted(() => ({
	store: null as unknown as ReturnType<typeof makeStore>,
	diskTokens: null as TokensData | null,
	tokenDataAdapter: undefined as
		| {
			getTokenData: () => Promise<TokensData | null> | TokensData | null;
			setTokenData: (next: TokensData) => Promise<void> | void;
			clearTokenData: () => Promise<void> | void;
		}
		| undefined,
	onReauthRequired: undefined as ((reason?: string) => void) | undefined,
	getPublicKey: vi.fn(async () => PUBKEY),
}));

vi.mock("@/State/store/store", () => ({
	get default() {
		return mocks.store;
	},
}));

vi.mock("./sanctumTokensStore", () => ({
	readSanctumTokens: vi.fn(async () => mocks.diskTokens),
	createSanctumTokenDataAdapter: vi.fn(() => ({
		getTokenData: async () => mocks.diskTokens,
		setTokenData: async (next: TokensData) => {
			mocks.diskTokens = next;
		},
		clearTokenData: async () => {
			mocks.diskTokens = null;
		},
	})),
}));

vi.mock("./sanctumIdentitySdkManager", () => ({
	getOrCreateSanctumIdentitySdk: vi.fn(
		(args: {
			tokenDataAdapter: typeof mocks.tokenDataAdapter;
			onReauthRequired?: (reason?: string) => void;
		}) => {
			mocks.tokenDataAdapter = args.tokenDataAdapter;
			mocks.onReauthRequired = args.onReauthRequired;
			return {
				api: {
					getPublicKey: () => mocks.getPublicKey(),
					getRelays: vi.fn(),
					encrypt: vi.fn(),
					decrypt: vi.fn(),
					signEvent: vi.fn(),
				},
			};
		},
	),
	clearSanctumIdentitySdk: vi.fn(),
}));

import { getIdentityNostrApi } from "./identityNostrApi";

const runtimeIdentity: ScopedRuntimeIdentitySanctum = {
	type: IdentityType.SANCTUM,
	pubkey: PUBKEY,
	unlockedAtMs: 1,
};

describe("getIdentityNostrApi (Sanctum reauthReason clearing)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.diskTokens = sampleTokens;
		mocks.onReauthRequired = undefined;
		mocks.getPublicKey.mockResolvedValue(PUBKEY);
	});

	it("clears a stale reauthReason when verification succeeds with tokens on disk", async () => {
		mocks.store = makeStore(ErrorCode.REFRESH_TOKEN_EXPIRED);

		await getIdentityNostrApi(runtimeIdentity);

		const entry = mocks.store.getState().identitiesRegistry.entities[PUBKEY];
		expect(entry?.type === IdentityType.SANCTUM && entry.reauthReason).toBeUndefined();
	});

	it("does not erase a newer reauthReason raised while verification was in flight", async () => {
		mocks.store = makeStore();
		mocks.getPublicKey.mockImplementation(async () => {
			mocks.diskTokens = null;
			mocks.onReauthRequired?.(ErrorCode.GRANT_REVOKED);
			return PUBKEY;
		});

		await getIdentityNostrApi(runtimeIdentity);

		const entry = mocks.store.getState().identitiesRegistry.entities[PUBKEY];
		expect(entry?.type === IdentityType.SANCTUM && entry.reauthReason).toBe(
			ErrorCode.GRANT_REVOKED,
		);
	});

	it("reverifies when disk credentials change during verification and rejects mismatched replacement", async () => {
		mocks.store = makeStore(ErrorCode.REFRESH_TOKEN_EXPIRED);
		let calls = 0;
		mocks.getPublicKey.mockImplementation(async () => {
			calls += 1;
			if (calls === 1) {
				mocks.diskTokens = {
					...sampleTokens,
					access_token: "replacement-access",
					refresh_token: "replacement-refresh",
				};
				return PUBKEY;
			}
			return "f".repeat(64);
		});

		await expect(getIdentityNostrApi(runtimeIdentity)).rejects.toThrow(
			"Identity does not match this Sanctum profile",
		);
		expect(calls).toBe(2);
		const entry = mocks.store.getState().identitiesRegistry.entities[PUBKEY];
		expect(entry?.type === IdentityType.SANCTUM && entry.reauthReason).toBe(
			ErrorCode.REFRESH_TOKEN_EXPIRED,
		);
	});

	it("reverifies and clears stale reauthReason when replacement credentials match the profile", async () => {
		mocks.store = makeStore(ErrorCode.REFRESH_TOKEN_EXPIRED);
		let calls = 0;
		mocks.getPublicKey.mockImplementation(async () => {
			calls += 1;
			if (calls === 1) {
				mocks.diskTokens = {
					...sampleTokens,
					access_token: "replacement-access",
					refresh_token: "replacement-refresh",
				};
			}
			return PUBKEY;
		});

		await getIdentityNostrApi(runtimeIdentity);

		expect(calls).toBe(2);
		const entry = mocks.store.getState().identitiesRegistry.entities[PUBKEY];
		expect(entry?.type === IdentityType.SANCTUM && entry.reauthReason).toBeUndefined();
	});

	it("retries verification if a stale lookup mismatches after valid replacement credentials land on disk", async () => {
		mocks.store = makeStore(ErrorCode.REFRESH_TOKEN_EXPIRED);
		let calls = 0;
		mocks.getPublicKey.mockImplementation(async () => {
			calls += 1;
			if (calls === 1) {
				mocks.diskTokens = {
					...sampleTokens,
					access_token: "replacement-access",
					refresh_token: "replacement-refresh",
				};
				return "f".repeat(64);
			}
			return PUBKEY;
		});

		await getIdentityNostrApi(runtimeIdentity);

		expect(calls).toBe(2);
		const entry = mocks.store.getState().identitiesRegistry.entities[PUBKEY];
		expect(entry?.type === IdentityType.SANCTUM && entry.reauthReason).toBeUndefined();
	});

	it("accepts the SDK's own token rotation on short-lived access tokens without false verification failure", async () => {
		mocks.store = makeStore(ErrorCode.REFRESH_TOKEN_EXPIRED);
		let rotations = 0;
		mocks.getPublicKey.mockImplementation(async () => {
			rotations += 1;
			// Mirror SessionManager.updateTokensIfRefreshMatches reading current token before writing rotated token.
			await mocks.tokenDataAdapter?.getTokenData();
			await mocks.tokenDataAdapter?.setTokenData({
				...sampleTokens,
				access_token: `rotated-access-${rotations}`,
				refresh_token: `rotated-refresh-${rotations}`,
				expires_at: Date.now() + 30_000,
			});
			return PUBKEY;
		});

		await getIdentityNostrApi(runtimeIdentity);

		expect(rotations).toBe(1);
		const entry = mocks.store.getState().identitiesRegistry.entities[PUBKEY];
		expect(entry?.type === IdentityType.SANCTUM && entry.reauthReason).toBeUndefined();
	});

	it("still reverifies when a concurrent SDK refresh rotates a different replacement grant for the same account", async () => {
		mocks.store = makeStore(ErrorCode.REFRESH_TOKEN_EXPIRED);
		let calls = 0;
		mocks.getPublicKey.mockImplementation(async () => {
			calls += 1;
			if (calls === 1) {
				// Keep identifier + account_identifier identical to exercise refresh-token ancestry.
				mocks.diskTokens = {
					...sampleTokens,
					access_token: "other-access-1",
					refresh_token: "other-refresh-1",
				};
				await mocks.tokenDataAdapter?.getTokenData();
				await mocks.tokenDataAdapter?.setTokenData({
					...mocks.diskTokens,
					access_token: "other-access-2",
					refresh_token: "other-refresh-2",
				});
				return PUBKEY;
			}
			return "f".repeat(64);
		});

		await expect(getIdentityNostrApi(runtimeIdentity)).rejects.toThrow(
			"Identity does not match this Sanctum profile",
		);
		expect(calls).toBe(2);
		const entry = mocks.store.getState().identitiesRegistry.entities[PUBKEY];
		expect(entry?.type === IdentityType.SANCTUM && entry.reauthReason).toBe(
			ErrorCode.REFRESH_TOKEN_EXPIRED,
		);
	});
});
