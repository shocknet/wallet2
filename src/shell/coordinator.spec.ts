import { createDeferred } from "@/lib/deferred";
import { configureStore } from "@reduxjs/toolkit";
import { describe, expect, it, vi } from "vitest";
import { identitiesRegistryActions, identitiesRegistrySlice } from "@/State/identitiesRegistry/slice";
import { IdentityType, type IdentitySanctum } from "@/State/identitiesRegistry/types";
import type { AppThunkDispatch } from "@/State/store/store";
import {
	cancelIdentityUnlock,
	completeSanctumReauth,
	proceedAfterIdentityUnlocked,
	requestIdentityUnlock,
} from "./coordinator";
import { shellActions, shellSlice } from "./slice";
import type { ScopedRuntimeIdentitySanctum } from "./types";

const mocks = vi.hoisted(() => ({
	getIdentityNostrApi: vi.fn(),
	switchIdentity: vi.fn(() => () => Promise.resolve()),
}));

vi.mock("@/State/identitiesRegistry/helpers/identityNostrApi", () => ({
	getIdentityNostrApi: mocks.getIdentityNostrApi,
}));
vi.mock("@/State/identitiesRegistry/thunks", () => ({
	switchIdentity: mocks.switchIdentity,
}));

vi.mock("./migrations", () => ({
	runShellMigrations: vi.fn(),
}));

vi.mock("./migrations/deviceToIdentities", () => ({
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

const runtimeIdentity: ScopedRuntimeIdentitySanctum = {
	type: IdentityType.SANCTUM,
	pubkey: PUBKEY,
	unlockedAtMs: 1,
};

function createTestStore() {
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
	};
	store.dispatch(identitiesRegistryActions._createNewIdentity({ identity }));
	const dispatch = store.dispatch as unknown as AppThunkDispatch;
	dispatch(requestIdentityUnlock({ identityId: PUBKEY, reason: "single-identity" }));
	return { dispatch, session: () => store.getState().shell.identitySession };
}

describe("identity verification", () => {
	it.each(["unlock", "reauth"])("ignores a cancelled %s even if the same profile is requested again", async (flow) => {
		const { dispatch, session } = createTestStore();
		const verification = createDeferred<void>();
		mocks.getIdentityNostrApi.mockReturnValueOnce(verification);
		if (flow === "reauth") {
			dispatch(shellActions.sanctumReauthRequired({ runtimeIdentity }));
		}
		const pending = dispatch(flow === "reauth" ? completeSanctumReauth() : proceedAfterIdentityUnlocked(runtimeIdentity));
		dispatch(cancelIdentityUnlock());
		dispatch(requestIdentityUnlock({ identityId: PUBKEY, reason: "user-selected" }));
		verification.resolve();
		await pending;
		expect(session()).toMatchObject({ kind: "unlock-requested", identityId: PUBKEY });
		expect(mocks.switchIdentity).not.toHaveBeenCalled();
	});

	it("ignores a late failure after switching profiles", async () => {
		const { dispatch, session } = createTestStore();
		const verification = createDeferred<void>();
		mocks.getIdentityNostrApi.mockReturnValueOnce(verification);
		const pending = dispatch(proceedAfterIdentityUnlocked(runtimeIdentity));
		dispatch(requestIdentityUnlock({ identityId: OTHER_PUBKEY, reason: "user-selected" }));
		verification.reject(new Error("offline"));
		await pending;
		expect(session()).toMatchObject({ kind: "unlock-requested", identityId: OTHER_PUBKEY });
	});

	it("keeps the current verification for a duplicate unlock request", async () => {
		const { dispatch, session } = createTestStore();
		const pending = dispatch(proceedAfterIdentityUnlocked(runtimeIdentity));
		dispatch(requestIdentityUnlock({ identityId: PUBKEY, reason: "user-selected" }));
		await pending;
		expect(mocks.switchIdentity).toHaveBeenCalledWith(runtimeIdentity);
		expect(session()).toEqual({ kind: "none" });
	});
});
