import type {
	AppThunk,
} from "@/State/store/store";
import { ErrorCode, SanctumDKError } from "sanctum-sdk";
import {
	IdentityType,
} from "../State/identitiesRegistry/types";
import { createIdentity, switchIdentity, type CreateIdentityInput } from "../State/identitiesRegistry/thunks";
import type { PendingSourceDoc } from "../State/identitiesRegistry/types";
import { selectIdentities } from "../State/identitiesRegistry/slice";
import { shellActions } from "./slice";
import { runShellMigrations } from "./migrations";
import {
	clearLegacyBackupState,
	drainPendingDeviceToIdentitiesLocalSources,
	type DeviceToIdentitiesMigrationFailure,
} from "./migrations/deviceToIdentities";
import {
	continueFreshAfterSecureIdentitiesFailure,
} from "./migrations/secureIdentities";
import type {
	DeviceToIdentitiesRepairAction,
	IdentitySessionStatus,
	ScopedRuntimeIdentity,
	SecureIdentitiesRepairAction,
	UnlockReason,
} from "./types";
import type { SecureIdentitiesMigrationFailure } from "./migrations/secureIdentities/errors";
import { selectIdentitySession } from "./selectors";
import { resolveStartupIdentityTarget } from "./resolveStartupIdentity";
import { materializePushIntent, shouldClearPushIntent } from "./pushIntent";
import dLogger from "@/Api/helpers/debugLog";
import { getIdentityNostrApi } from "@/State/identitiesRegistry/helpers/identityNostrApi";





export const startShell =
	(): AppThunk<Promise<void>> => async (dispatch) => {
		dispatch(shellActions.migrationStarted());

		const migrationResult = await dispatch(runShellMigrations());

		if (!migrationResult.ok) {
			dispatch(
				shellActions.migrationFailed({
					failure: migrationResult.failure,
				}),
			);
			return;
		}

		dispatch(continueAfterMigrationSuccess());
	};


export const repairDeviceToIdentitiesMigration =
	(
		_failure: DeviceToIdentitiesMigrationFailure,
		action: DeviceToIdentitiesRepairAction,
	): AppThunk<Promise<void>> =>
		async (dispatch) => {
			if (action === "continue-with-local-sources") {
				clearLegacyBackupState();
			}

			await dispatch(startShell());
		};

export const repairSecureIdentitiesMigration =
	(
		failure: SecureIdentitiesMigrationFailure,
		action: SecureIdentitiesRepairAction,
	): AppThunk<Promise<void>> =>
		async (dispatch) => {
			if (action === "drop") {
				await continueFreshAfterSecureIdentitiesFailure(failure);
			}

			await dispatch(startShell());
		};

const continueAfterMigrationSuccess =
	(): AppThunk<void> => (dispatch, getState) => {
		dispatch(shellActions.migrationSucceeded());

		const state = getState();

		if (selectIdentities(state).length === 0) {
			dispatch(shellActions.pushIntentCleared());
			dispatch(shellActions.startupIdentityResolved());
			return;
		}

		const target = resolveStartupIdentityTarget(state);

		if (target) {
			dispatch(
				shellActions.identityUnlockRequested({
					identityId: target.identityId,
					reason: target.reason,
				}),
			);
		} else {
			dispatch(shellActions.identitySessionCleared());
		}

		if (!target || target.source !== "push") {
			dispatch(shellActions.pushIntentCleared());
		}

		dispatch(shellActions.startupIdentityResolved());
	};

export const proceedAfterIdentityUnlocked = (
	runtimeIdentity: ScopedRuntimeIdentity,
): AppThunk<Promise<void>> => async (dispatch, getState) => {
	const session = selectIdentitySession(getState());
	if (session.kind !== "unlock-requested" || session.identityId !== runtimeIdentity.pubkey) return;
	const verification = await dispatch(verifySanctumSession(
		runtimeIdentity,
	));

	if (selectIdentitySession(getState()) !== session) return;
	if (verification.kind === "reauth-required") {
		if (runtimeIdentity.type !== IdentityType.SANCTUM) return;
		dispatch(
			shellActions.sanctumReauthRequired({
				runtimeIdentity,
				reason: verification.reason,
			}),
		);
		return;
	}

	if (verification.kind === "load-failed") {
		dispatch(
			shellActions.identityLoadFailed({
				identityId: runtimeIdentity.pubkey,
				message: verification.message,
			}),
		);
		return;
	}

	await dispatch(completeShellIdentityLoad(runtimeIdentity));
};

export const requestIdentityUnlock =
	(input: {
		identityId: string;
		reason: UnlockReason;
	}): AppThunk<void> =>
		(dispatch, getState) => {
			const session = selectIdentitySession(getState());
			if (session.kind === "unlock-requested" && session.identityId === input.identityId) return;
			dispatch(
				shellActions.identityUnlockRequested({
					identityId: input.identityId,
					reason: input.reason,
				}),
			);
		};

function identityIdFromSession(session: IdentitySessionStatus): string | null {
	switch (session.kind) {
		case "none":
			return null;
		case "sanctum-reauth":
			return session.runtimeIdentity.pubkey;
		case "unlock-requested":
		case "loading":
		case "load-failed":
			return session.identityId;
	}
}

export const cancelIdentityUnlock = (): AppThunk<void> => (dispatch, getState) => {
	const state = getState();
	const identityId = identityIdFromSession(selectIdentitySession(state));
	dispatch(shellActions.identitySessionCleared());
	if (shouldClearPushIntent(state, identityId)) {
		dispatch(shellActions.pushIntentCleared());
	}
};


export const createAndRequestIdentityLoad = (
	input: CreateIdentityInput,
	localDocs: PendingSourceDoc[] = [],
): AppThunk<Promise<void>> => async (dispatch) => {
	const runtimeIdentity = await dispatch(createIdentity(input, localDocs));
	await dispatch(completeShellIdentityLoad(runtimeIdentity));
};

export const completeShellIdentityLoad = (
	runtimeIdentity: ScopedRuntimeIdentity,
): AppThunk<Promise<void>> => async (dispatch, getState) => {
	const log = dLogger.withContext({
		procedure: "complete-shell-identity-load",
		data: { pubkey: runtimeIdentity.pubkey },
	});

	dispatch(
		shellActions.identityLoadingStarted({
			identityId: runtimeIdentity.pubkey,
		}),
	);

	try {
		await dispatch(switchIdentity(runtimeIdentity));
	} catch (error) {
		const message =
			error instanceof Error
				? error.message
				: "Failed to load this profile";
		log.error("identity-load-failed", { message, error });
		dispatch(
			shellActions.identityLoadFailed({
				identityId: runtimeIdentity.pubkey,
				message,
			}),
		);
		if (shouldClearPushIntent(getState(), runtimeIdentity.pubkey)) {
			dispatch(shellActions.pushIntentCleared());
		}
		return;
	}

	try {
		await dispatch(drainPendingDeviceToIdentitiesLocalSources());
	} catch (error) {
		log.error("drain-pending-local-sources-failed", { error });
	}

	dispatch(materializePushIntent());
	dispatch(shellActions.identitySessionCleared());
};




export const completeSanctumReauth =
	(): AppThunk<Promise<void>> =>
		async (dispatch, getState) => {
			const session = selectIdentitySession(getState());

			if (session.kind !== "sanctum-reauth") {
				return;
			}

			const runtimeIdentity = session.runtimeIdentity;

			if (runtimeIdentity.type !== IdentityType.SANCTUM) {
				dispatch(shellActions.identitySessionCleared());
				return;
			}

			const verification = await dispatch(verifySanctumSession(runtimeIdentity));
			if (selectIdentitySession(getState()) !== session) return;

			if (verification.kind === "reauth-required") {
				throw new Error(verification.reason);
			}
			if (verification.kind === "load-failed") {
				throw new Error(verification.message);
			}


			await dispatch(completeShellIdentityLoad(runtimeIdentity));
		};



const TERMINAL_SANCTUM_REAUTH_MESSAGES: Record<string, string> = {
	[ErrorCode.NOT_AUTHENTICATED]: "Please sign in to Sanctum to continue.",
	[ErrorCode.REFRESH_TOKEN_EXPIRED]: "Your Sanctum session expired. Please sign in again.",
	[ErrorCode.REFRESH_TOKEN_INVALID]: "Your Sanctum session is no longer valid. Please sign in again.",
	[ErrorCode.REFRESH_TOKEN_REPLAYED]: "Your Sanctum session was invalidated. Please sign in again.",
	[ErrorCode.GRANT_REVOKED]: "Your Sanctum access was revoked. Please sign in again.",
};



const SANCTUM_PROFILE_MISMATCH = "Identity does not match this Sanctum profile";

function resolveTerminalSanctumAuthReason(error: unknown): string | null {
	if (error instanceof SanctumDKError) {
		return TERMINAL_SANCTUM_REAUTH_MESSAGES[error.code] ?? null;
	}
	if (error instanceof Error && error.message === SANCTUM_PROFILE_MISMATCH) {
		return error.message;
	}
	return null;
}

type SanctumVerificationResult =
	| { kind: "ok" }
	| { kind: "reauth-required"; reason: string }
	| { kind: "load-failed"; message: string };

const verifySanctumSession =
	(
		runtimeIdentity: ScopedRuntimeIdentity,
	): AppThunk<Promise<SanctumVerificationResult>> =>
		async (_, getState) => {
			if (runtimeIdentity.type !== IdentityType.SANCTUM) {
				return { kind: "ok" };
			}

			const identity = getState().identitiesRegistry.entities[runtimeIdentity.pubkey];
			if (!identity || identity.type !== IdentityType.SANCTUM) {
				return {
					kind: "load-failed",
					message: "Sanctum profile is missing",
				};
			}

			try {
				await getIdentityNostrApi(runtimeIdentity);
				return { kind: "ok" };
			} catch (error) {
				const terminalReason = resolveTerminalSanctumAuthReason(error);
				if (terminalReason) {
					return {
						kind: "reauth-required",
						reason: terminalReason,
					};
				}
				return {
					kind: "load-failed",
					message: error instanceof Error
						? error.message
						: "Could not verify Sanctum session",
				};
			}
		}

