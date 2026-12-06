import { configureStore } from "@reduxjs/toolkit";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorCode, SanctumDKError, type TokensData } from "sanctum-sdk";
import { identitiesRegistryActions, identitiesRegistrySlice } from "@/State/identitiesRegistry/slice";
import { IdentityType, type IdentitySanctum } from "@/State/identitiesRegistry/types";
import type { AppThunkDispatch } from "@/State/store/store";
import {
	cancelIdentityUnlock,
	completeSanctumReauth,
	completeShellIdentityLoad,
	proceedAfterIdentityUnlocked,
	requestIdentityUnlock,
} from "./coordinator";
import { shellActions, shellSlice } from "./slice";
import type { ScopedRuntimeIdentitySanctum } from "./types";

const mocks = vi.hoisted(() => {
	class MockStaleIdentitySwitchError extends Error {
		constructor() {
			super("Identity switch was superseded");
			this.name = "StaleIdentitySwitchError";
		}
	}
	return {
		StaleIdentitySwitchError: MockStaleIdentitySwitchError,
		readSanctumTokens: vi.fn(async (_pubkey: string): Promise<TokensData | null> => null),
		writeSanctumTokensIf: vi.fn(
			async (
				pubkey: string,
				_tokens: TokensData,
				shouldWrite: (onDisk: TokensData | null) => boolean,
			): Promise<boolean> => shouldWrite(await mocks.readSanctumTokens(pubkey)),
		),
		getIdentityNostrApi: vi.fn(async () => ({})),
		verifySanctumTokensInMemory: vi.fn(async (_pubkey: string, tokens: TokensData) => tokens),
		clearSanctumIdentitySdk: vi.fn((_pubkey: string) => undefined),
		switchIdentity: vi.fn(
			(_identity: unknown, _options?: { shouldCommit?: () => boolean }) => () => Promise.resolve(),
		),
	};
});

vi.mock("@/State/identitiesRegistry/helpers/sanctumTokensStore", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/State/identitiesRegistry/helpers/sanctumTokensStore")>();
	return {
		...actual,
		readSanctumTokens: (pubkey: string) => mocks.readSanctumTokens(pubkey),
		writeSanctumTokensIf: (
			pubkey: string,
			tokens: TokensData,
			shouldWrite: (onDisk: TokensData | null) => boolean,
		) => mocks.writeSanctumTokensIf(pubkey, tokens, shouldWrite),
	};
});

vi.mock("@/State/identitiesRegistry/helpers/identityNostrApi", () => ({
	getIdentityNostrApi: () => mocks.getIdentityNostrApi(),
	verifySanctumTokensInMemory: (pubkey: string, tokens: TokensData) =>
		mocks.verifySanctumTokensInMemory(pubkey, tokens),
}));

vi.mock("@/State/identitiesRegistry/helpers/sanctumIdentitySdkManager", () => ({
	clearSanctumIdentitySdk: (pubkey: string) => mocks.clearSanctumIdentitySdk(pubkey),
}));

vi.mock("@/State/identitiesRegistry/thunks", () => ({
	createIdentity: vi.fn(),
	StaleIdentitySwitchError: mocks.StaleIdentitySwitchError,
	switchIdentity: (identity: unknown, options?: { shouldCommit?: () => boolean }) =>
		mocks.switchIdentity(identity, options),
}));

vi.mock("./migrations", () => ({
	runShellMigrations: vi.fn(),
}));

vi.mock("./migrations/deviceToIdentities", () => ({
	continueFreshAfterDeviceToIdentitiesFailure: vi.fn(),
	drainPendingDeviceToIdentitiesLocalSources: () => () => Promise.resolve(),
}));

vi.mock("./migrations/secureIdentities", () => ({
	continueFreshAfterSecureIdentitiesFailure: vi.fn(),
}));

vi.mock("./pushIntent", () => ({
	materializePushIntent: () => () => undefined,
	shouldClearPushIntent: () => false,
}));

const PUBKEY = "a".repeat(64);
const OTHER_PUBKEY = "b".repeat(64);

const sampleTokens: TokensData = {
	access_token: "access-1",
	refresh_token: "refresh-1",
	identifier: "user@example.com",
	account_identifier: "use...@example.com",
	expires_at: Date.now() + 3_600_000,
	refresh_expires_at: Date.now() + 86_400_000,
};

const runtimeIdentity: ScopedRuntimeIdentitySanctum = {
	type: IdentityType.SANCTUM,
	pubkey: PUBKEY,
	unlockedAtMs: 1,
};

function createTestStore(reauthReason?: string) {
	const store = configureStore({
		reducer: {
			identitiesRegistry: identitiesRegistrySlice.reducer,
			shell: shellSlice.reducer,
		},
	});
	const identity: IdentitySanctum = {
		type: IdentityType.SANCTUM,
		pubkey: PUBKEY,
		label: "Sanctum",
		createdAt: 1,
		wrappedDataKey: { storage: "inline", wrappedDataKeyCiphertext: "ct" },
		reauthReason,
	};
	store.dispatch(identitiesRegistryActions._createNewIdentity({ identity }));
	(store.dispatch as unknown as AppThunkDispatch)(
		requestIdentityUnlock({ identityId: PUBKEY, reason: "single-identity" }),
	);
	return store;
}

describe("proceedAfterIdentityUnlocked (Sanctum session verification)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.switchIdentity.mockImplementation(
			(_identity: unknown, _options?: { shouldCommit?: () => boolean }) => () => Promise.resolve(),
		);
		mocks.writeSanctumTokensIf.mockImplementation(
			async (
				pubkey: string,
				_tokens: TokensData,
				shouldWrite: (onDisk: TokensData | null) => boolean,
			) => shouldWrite(await mocks.readSanctumTokens(pubkey)),
		);
	});

	it("verifies disk tokens and loads identity even when stale reauthReason is present", async () => {
		const store = createTestStore(ErrorCode.REFRESH_TOKEN_EXPIRED);
		mocks.readSanctumTokens.mockResolvedValue(sampleTokens);
		mocks.getIdentityNostrApi.mockResolvedValue({});

		await (store.dispatch as unknown as AppThunkDispatch)(
			proceedAfterIdentityUnlocked(runtimeIdentity),
		);

		expect(mocks.getIdentityNostrApi).toHaveBeenCalledTimes(1);
		expect(mocks.switchIdentity).toHaveBeenCalledWith(
			runtimeIdentity,
			expect.objectContaining({ shouldCommit: expect.any(Function) }),
		);
		expect(store.getState().shell.identitySession.kind).toBe("none");
	});

	it("preserves formatted reauthReason when tokens are missing on disk", async () => {
		const store = createTestStore(ErrorCode.REFRESH_TOKEN_EXPIRED);
		mocks.readSanctumTokens.mockResolvedValue(null);

		await (store.dispatch as unknown as AppThunkDispatch)(
			proceedAfterIdentityUnlocked(runtimeIdentity),
		);

		expect(mocks.getIdentityNostrApi).not.toHaveBeenCalled();
		expect(store.getState().shell.identitySession).toEqual({
			kind: "sanctum-reauth",
			runtimeIdentity,
			reason: "Your Sanctum session expired. Please sign in again.",
		});
	});

	it("routes to sanctum-reauth if tokens disappear while verification is in flight", async () => {
		const store = createTestStore();
		mocks.readSanctumTokens
			.mockResolvedValueOnce(sampleTokens)
			.mockResolvedValueOnce(null);
		mocks.getIdentityNostrApi.mockImplementation(async () => {
			store.dispatch(
				identitiesRegistryActions.markSanctumReauthRequired({
					pubkey: PUBKEY,
					reason: ErrorCode.GRANT_REVOKED,
				}),
			);
			return {};
		});

		await (store.dispatch as unknown as AppThunkDispatch)(
			proceedAfterIdentityUnlocked(runtimeIdentity),
		);

		expect(mocks.switchIdentity).not.toHaveBeenCalled();
		expect(store.getState().shell.identitySession).toEqual({
			kind: "sanctum-reauth",
			runtimeIdentity,
			reason: "Your Sanctum access was revoked. Please sign in again.",
		});
	});

	it("routes terminal SanctumDKError codes to sanctum-reauth", async () => {
		const store = createTestStore();
		mocks.readSanctumTokens.mockResolvedValue(sampleTokens);
		mocks.getIdentityNostrApi.mockRejectedValue(
			new SanctumDKError("Re-authentication required", ErrorCode.REFRESH_TOKEN_EXPIRED, false),
		);

		await (store.dispatch as unknown as AppThunkDispatch)(
			proceedAfterIdentityUnlocked(runtimeIdentity),
		);

		expect(store.getState().shell.identitySession).toEqual({
			kind: "sanctum-reauth",
			runtimeIdentity,
			reason: "Your Sanctum session expired. Please sign in again.",
		});
	});

	it("routes terminal SanctumDKError during switchIdentity to sanctum-reauth", async () => {
		const store = createTestStore();
		mocks.readSanctumTokens.mockResolvedValue(sampleTokens);
		mocks.getIdentityNostrApi.mockResolvedValue({});
		mocks.switchIdentity.mockReturnValue(() =>
			Promise.reject(new SanctumDKError("Re-authentication required", ErrorCode.GRANT_REVOKED, false)),
		);

		await (store.dispatch as unknown as AppThunkDispatch)(
			proceedAfterIdentityUnlocked(runtimeIdentity),
		);

		expect(store.getState().shell.identitySession).toEqual({
			kind: "sanctum-reauth",
			runtimeIdentity,
			reason: "Your Sanctum access was revoked. Please sign in again.",
		});
	});

	it("routes transient network or server errors to load-failed instead of sanctum-reauth", async () => {
		const store = createTestStore();
		mocks.readSanctumTokens.mockResolvedValue(sampleTokens);
		mocks.getIdentityNostrApi.mockRejectedValue(new Error("Failed to fetch"));

		await (store.dispatch as unknown as AppThunkDispatch)(
			proceedAfterIdentityUnlocked(runtimeIdentity),
		);

		expect(store.getState().shell.identitySession).toEqual({
			kind: "load-failed",
			identityId: PUBKEY,
			message: "Failed to fetch",
		});
	});

	it("routes storage read rejections to load-failed instead of hanging unlock", async () => {
		const store = createTestStore();
		mocks.readSanctumTokens.mockRejectedValue(new Error("IndexedDB unavailable"));

		await (store.dispatch as unknown as AppThunkDispatch)(
			proceedAfterIdentityUnlocked(runtimeIdentity),
		);

		expect(store.getState().shell.identitySession).toEqual({
			kind: "load-failed",
			identityId: PUBKEY,
			message: "IndexedDB unavailable",
		});
	});

	it("ignores late verification result after unlock is cancelled", async () => {
		const store = createTestStore();
		mocks.readSanctumTokens.mockResolvedValue(sampleTokens);
		let resolveVerify!: () => void;
		mocks.getIdentityNostrApi.mockImplementation(
			() => new Promise<object>((resolve) => { resolveVerify = () => resolve({}); }),
		);

		const pending = (store.dispatch as unknown as AppThunkDispatch)(
			proceedAfterIdentityUnlocked(runtimeIdentity),
		);
		await Promise.resolve();
		(store.dispatch as unknown as AppThunkDispatch)(cancelIdentityUnlock());
		resolveVerify();
		await pending;

		expect(mocks.switchIdentity).not.toHaveBeenCalled();
		expect(store.getState().shell.identitySession).toEqual({ kind: "none" });
	});

	it("ignores late verification result when replaced by another profile unlock", async () => {
		const store = createTestStore();
		mocks.readSanctumTokens.mockResolvedValue(sampleTokens);
		let resolveVerify!: () => void;
		mocks.getIdentityNostrApi.mockImplementation(
			() => new Promise<object>((resolve) => { resolveVerify = () => resolve({}); }),
		);

		const pending = (store.dispatch as unknown as AppThunkDispatch)(
			proceedAfterIdentityUnlocked(runtimeIdentity),
		);
		await Promise.resolve();
		(store.dispatch as unknown as AppThunkDispatch)(
			requestIdentityUnlock({ identityId: OTHER_PUBKEY, reason: "user-selected" }),
		);
		resolveVerify();
		await pending;

		expect(mocks.switchIdentity).not.toHaveBeenCalled();
		expect(store.getState().shell.identitySession).toEqual({
			kind: "unlock-requested",
			identityId: OTHER_PUBKEY,
			reason: "user-selected",
		});
	});

	it("keeps in-flight verification when duplicate unlock is requested for the same profile", async () => {
		const store = createTestStore();
		mocks.readSanctumTokens.mockResolvedValue(sampleTokens);
		let resolveVerify!: () => void;
		mocks.getIdentityNostrApi.mockImplementation(
			() => new Promise<object>((resolve) => { resolveVerify = () => resolve({}); }),
		);

		const pending = (store.dispatch as unknown as AppThunkDispatch)(
			proceedAfterIdentityUnlocked(runtimeIdentity),
		);
		await Promise.resolve();
		(store.dispatch as unknown as AppThunkDispatch)(
			requestIdentityUnlock({ identityId: PUBKEY, reason: "user-selected" }),
		);
		resolveVerify();
		await pending;

		expect(mocks.switchIdentity).toHaveBeenCalledWith(
			runtimeIdentity,
			expect.objectContaining({ shouldCommit: expect.any(Function) }),
		);
		expect(store.getState().shell.identitySession).toEqual({ kind: "none" });
	});

	it("ignores stale identity load completion and error after a newer unlock starts", async () => {
		const store = createTestStore();
		let finishSwitch!: (err?: Error) => void;
		let capturedShouldCommit: (() => boolean) | undefined;
		mocks.switchIdentity.mockImplementation(
			(_identity: unknown, options?: { shouldCommit?: () => boolean }) => () => {
				capturedShouldCommit = options?.shouldCommit;
				return new Promise<void>((resolve, reject) => {
					finishSwitch = (err?: Error) => (err ? reject(err) : resolve());
				});
			},
		);

		const pendingLoad = (store.dispatch as unknown as AppThunkDispatch)(
			completeShellIdentityLoad(runtimeIdentity),
		);
		expect(capturedShouldCommit?.()).toBe(true);

		(store.dispatch as unknown as AppThunkDispatch)(
			requestIdentityUnlock({ identityId: OTHER_PUBKEY, reason: "user-selected" }),
		);
		expect(capturedShouldCommit?.()).toBe(false);

		finishSwitch(new Error("late failure"));
		await pendingLoad;

		expect(store.getState().shell.identitySession).toEqual({
			kind: "unlock-requested",
			identityId: OTHER_PUBKEY,
			reason: "user-selected",
		});
	});

	it("ignores stale identity load success so it does not clear a newer unlock session", async () => {
		const store = createTestStore();
		let finishSwitch!: () => void;
		mocks.switchIdentity.mockImplementation(
			() => () => new Promise<void>((resolve) => { finishSwitch = resolve; }),
		);

		const pendingLoad = (store.dispatch as unknown as AppThunkDispatch)(
			completeShellIdentityLoad(runtimeIdentity),
		);
		(store.dispatch as unknown as AppThunkDispatch)(
			requestIdentityUnlock({ identityId: OTHER_PUBKEY, reason: "user-selected" }),
		);
		finishSwitch();
		await pendingLoad;

		expect(store.getState().shell.identitySession).toEqual({
			kind: "unlock-requested",
			identityId: OTHER_PUBKEY,
			reason: "user-selected",
		});
	});
});

describe("completeSanctumReauth", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.switchIdentity.mockImplementation(
			(_identity: unknown, _options?: { shouldCommit?: () => boolean }) => () => Promise.resolve(),
		);
		mocks.writeSanctumTokensIf.mockImplementation(
			async (
				pubkey: string,
				_tokens: TokensData,
				shouldWrite: (onDisk: TokensData | null) => boolean,
			) => shouldWrite(await mocks.readSanctumTokens(pubkey)),
		);
	});

	it("does not overwrite stored tokens if submitted tokens belong to a different Sanctum profile", async () => {
		const store = createTestStore(ErrorCode.REFRESH_TOKEN_EXPIRED);
		store.dispatch(
			shellActions.sanctumReauthRequired({
				runtimeIdentity,
				reason: "expired",
			}),
		);
		mocks.verifySanctumTokensInMemory.mockRejectedValue(
			new Error("Identity does not match this Sanctum profile"),
		);

		await expect(
			(store.dispatch as unknown as AppThunkDispatch)(completeSanctumReauth(sampleTokens)),
		).rejects.toThrow("Identity does not match this Sanctum profile");

		expect(mocks.writeSanctumTokensIf).not.toHaveBeenCalled();
		expect(mocks.switchIdentity).not.toHaveBeenCalled();
	});

	it("writes verified tokens and loads identity on matching profile", async () => {
		const store = createTestStore(ErrorCode.REFRESH_TOKEN_EXPIRED);
		store.dispatch(
			shellActions.sanctumReauthRequired({
				runtimeIdentity,
				reason: "expired",
			}),
		);
		const refreshedTokens: TokensData = { ...sampleTokens, access_token: "access-2" };
		mocks.verifySanctumTokensInMemory.mockResolvedValue(refreshedTokens);

		await (store.dispatch as unknown as AppThunkDispatch)(completeSanctumReauth(sampleTokens));

		expect(mocks.writeSanctumTokensIf).toHaveBeenCalledWith(
			PUBKEY,
			refreshedTokens,
			expect.any(Function),
		);
		expect(mocks.clearSanctumIdentitySdk).toHaveBeenCalledWith(PUBKEY);
		expect(mocks.switchIdentity).toHaveBeenCalledWith(
			runtimeIdentity,
			expect.objectContaining({ shouldCommit: expect.any(Function) }),
		);
		const entity = store.getState().identitiesRegistry.entities[PUBKEY];
		expect(entity?.type === IdentityType.SANCTUM && entity.reauthReason).toBeUndefined();
	});

	it("rechecks attempt validity inside writeSanctumTokensIf and aborts if cancelled before lock runs", async () => {
		const store = createTestStore(ErrorCode.REFRESH_TOKEN_EXPIRED);
		store.dispatch(
			shellActions.sanctumReauthRequired({
				runtimeIdentity,
				reason: "expired",
			}),
		);
		mocks.verifySanctumTokensInMemory.mockResolvedValue(sampleTokens);
		let lockEntered!: () => void;
		const onLockEntered = new Promise<void>((resolve) => {
			lockEntered = resolve;
		});
		let runInsideLock!: () => boolean;
		let committed = false;
		mocks.writeSanctumTokensIf.mockImplementation(
			(_pubkey: string, _tokens: TokensData, shouldWrite: (onDisk: TokensData | null) => boolean) =>
				new Promise<boolean>((resolve) => {
					runInsideLock = () => {
						const ok = shouldWrite(null);
						if (ok) committed = true;
						resolve(ok);
						return ok;
					};
					lockEntered();
				}),
		);

		const pending = (store.dispatch as unknown as AppThunkDispatch)(
			completeSanctumReauth(sampleTokens),
		);
		await onLockEntered;
		(store.dispatch as unknown as AppThunkDispatch)(cancelIdentityUnlock());
		expect(runInsideLock()).toBe(false);
		await pending;

		expect(committed).toBe(false);
		expect(mocks.clearSanctumIdentitySdk).not.toHaveBeenCalled();
		expect(mocks.switchIdentity).not.toHaveBeenCalled();
		expect(store.getState().shell.identitySession).toEqual({ kind: "none" });
	});

	it("does not overwrite newer sign-in tokens written by another tab during reauth verification", async () => {
		const store = createTestStore(ErrorCode.REFRESH_TOKEN_EXPIRED);
		store.dispatch(
			shellActions.sanctumReauthRequired({
				runtimeIdentity,
				reason: "expired",
			}),
		);

		let diskTokens: TokensData | null = null;
		mocks.readSanctumTokens.mockImplementation(async () => diskTokens);
		mocks.writeSanctumTokensIf.mockImplementation(
			async (
				_pubkey: string,
				tokens: TokensData,
				shouldWrite: (onDisk: TokensData | null) => boolean,
			) => {
				if (!shouldWrite(diskTokens)) return false;
				diskTokens = tokens;
				return true;
			},
		);

		let verifyStarted!: () => void;
		const onVerifyStarted = new Promise<void>((resolve) => {
			verifyStarted = resolve;
		});
		let releaseVerify!: () => void;
		const gateVerify = new Promise<void>((resolve) => {
			releaseVerify = resolve;
		});

		const olderTabATokens: TokensData = {
			...sampleTokens,
			refresh_token: "r1",
			expires_at: 10_000,
			refresh_expires_at: 50_000,
		};
		const newerTabBTokens: TokensData = {
			...sampleTokens,
			refresh_token: "r2",
			expires_at: 20_000,
			refresh_expires_at: 60_000,
		};

		mocks.verifySanctumTokensInMemory.mockImplementationOnce(async () => {
			verifyStarted();
			await gateVerify;
			return olderTabATokens;
		});

		const tabAReauth = (store.dispatch as unknown as AppThunkDispatch)(
			completeSanctumReauth(olderTabATokens),
		);
		await onVerifyStarted;

		// Tab B completes a newer sign-in and writes r2 to disk while Tab A is verifying r1.
		diskTokens = newerTabBTokens;
		releaseVerify();
		await tabAReauth;

		// Tab A must preserve Tab B's newer r2 on disk and still finish loading cleanly.
		expect(diskTokens).toEqual(newerTabBTokens);
		expect(mocks.clearSanctumIdentitySdk).toHaveBeenCalledWith(PUBKEY);
		expect(mocks.switchIdentity).toHaveBeenCalledWith(
			runtimeIdentity,
			expect.objectContaining({ shouldCommit: expect.any(Function) }),
		);
	});
});
