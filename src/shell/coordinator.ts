import type {
	AppThunk,
} from "@/State/store/store";
import { ErrorCode, SanctumDKError, type TokensData } from "sanctum-sdk";
import {
	IdentityType,
} from "../State/identitiesRegistry/types";
import {
	createIdentity,
	StaleIdentitySwitchError,
	switchIdentity,
	type CreateIdentityInput,
} from "../State/identitiesRegistry/thunks";
import { selectIdentities } from "../State/identitiesRegistry/slice";
import { clearSanctumReauthRequired } from "../State/identitiesRegistry/identitySyncThunks";
import { shellActions } from "./slice";
import { runShellMigrations } from "./migrations";
import {
	continueFreshAfterDeviceToIdentitiesFailure,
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
import {
	getIdentityNostrApi,
	verifySanctumTokensInMemory,
} from "@/State/identitiesRegistry/helpers/identityNostrApi";
import { clearSanctumIdentitySdk } from "@/State/identitiesRegistry/helpers/sanctumIdentitySdkManager";
import {
	isStoredSanctumTokenNewer,
	readSanctumTokens,
	writeSanctumTokensIf,
} from "@/State/identitiesRegistry/helpers/sanctumTokensStore";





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

export const retryShellMigration =
	(): AppThunk<Promise<void>> => async (dispatch) => {
		await dispatch(startShell());
	};

export const repairDeviceToIdentitiesMigration =
	(
		_failure: DeviceToIdentitiesMigrationFailure,
		action: DeviceToIdentitiesRepairAction,
	): AppThunk<Promise<void>> =>
		async (dispatch) => {
			if (action === "continue-fresh") {
				await continueFreshAfterDeviceToIdentitiesFailure();
				dispatch(continueAfterMigrationSuccess());
				return;
			}

			await dispatch(retryShellMigration());
		};

export const repairSecureIdentitiesMigration =
	(
		failure: SecureIdentitiesMigrationFailure,
		action: SecureIdentitiesRepairAction,
	): AppThunk<Promise<void>> =>
		async (dispatch) => {
			if (action === "continue-fresh") {
				await continueFreshAfterSecureIdentitiesFailure(failure);
				await dispatch(startShell());
				return;
			}

			await dispatch(retryShellMigration());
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

let unlockSessionSeq = 0;
let reauthAttemptSeq = 0;
let identityLoadSeq = 0;

function isUnlockSessionCurrent(
	session: IdentitySessionStatus,
	pubkey: string,
	seq: number,
): boolean {
	return (
		seq === unlockSessionSeq &&
		session.kind === "unlock-requested" &&
		session.identityId === pubkey
	);
}

const TERMINAL_SANCTUM_REAUTH_MESSAGES: Record<string, string> = {
	[ErrorCode.REFRESH_TOKEN_EXPIRED]: "Your Sanctum session expired. Please sign in again.",
	[ErrorCode.REFRESH_TOKEN_INVALID]: "Your Sanctum session is no longer valid. Please sign in again.",
	[ErrorCode.REFRESH_TOKEN_REPLAYED]: "Your Sanctum session was invalidated. Please sign in again.",
	[ErrorCode.GRANT_REVOKED]: "Your Sanctum access was revoked. Please sign in again.",
	[ErrorCode.NOT_AUTHENTICATED]: "Please sign in to Sanctum to continue.",
};

function formatSanctumReauthReason(reason?: string): string {
	if (!reason) return "Your Sanctum session expired or needs to be refreshed.";
	return TERMINAL_SANCTUM_REAUTH_MESSAGES[reason] ?? reason;
}

function resolveTerminalSanctumAuthReason(error: unknown): string | null {
	if (error instanceof SanctumDKError) {
		return TERMINAL_SANCTUM_REAUTH_MESSAGES[error.code] ?? null;
	}
	if (
		error instanceof Error &&
		error.message === "Identity does not match this Sanctum profile"
	) {
		return error.message;
	}
	return null;
}

type SanctumVerificationResult =
	| { kind: "ok" }
	| { kind: "reauth-required"; reason: string }
	| { kind: "load-failed"; message: string };

export const proceedAfterIdentityUnlocked = (
	runtimeIdentity: ScopedRuntimeIdentity,
): AppThunk<Promise<void>> => async (dispatch, getState) => {
	const seq = ++unlockSessionSeq;
	const verification = await dispatch(verifySanctumSession(runtimeIdentity));

	if (!isUnlockSessionCurrent(selectIdentitySession(getState()), runtimeIdentity.pubkey, seq)) {
		return;
	}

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
			const current = selectIdentitySession(getState());
			if (
				current.kind === "unlock-requested" &&
				current.identityId === input.identityId
			) {
				return;
			}
			unlockSessionSeq += 1;
			reauthAttemptSeq += 1;
			identityLoadSeq += 1;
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
	unlockSessionSeq += 1;
	reauthAttemptSeq += 1;
	identityLoadSeq += 1;
	const state = getState();
	const identityId = identityIdFromSession(selectIdentitySession(state));
	dispatch(shellActions.identitySessionCleared());
	if (shouldClearPushIntent(state, identityId)) {
		dispatch(shellActions.pushIntentCleared());
	}
};


export const createAndRequestIdentityLoad = (
	input: CreateIdentityInput,
): AppThunk<Promise<void>> => async (dispatch) => {
	const runtimeIdentity = await dispatch(createIdentity(input));
	await dispatch(completeShellIdentityLoad(runtimeIdentity));
};

export const completeShellIdentityLoad = (
	runtimeIdentity: ScopedRuntimeIdentity,
): AppThunk<Promise<void>> => async (dispatch, getState) => {
	const log = dLogger.withContext({
		procedure: "complete-shell-identity-load",
		data: { pubkey: runtimeIdentity.pubkey },
	});
	const loadSeq = ++identityLoadSeq;
	const isCurrentLoad = () => loadSeq === identityLoadSeq;

	dispatch(
		shellActions.identityLoadingStarted({
			identityId: runtimeIdentity.pubkey,
		}),
	);

	try {
		await dispatch(switchIdentity(runtimeIdentity, { shouldCommit: isCurrentLoad }));
	} catch (error) {
		if (error instanceof StaleIdentitySwitchError || !isCurrentLoad()) {
			return;
		}
		if (runtimeIdentity.type === IdentityType.SANCTUM) {
			const terminalReason = resolveTerminalSanctumAuthReason(error);
			if (terminalReason) {
				dispatch(
					shellActions.sanctumReauthRequired({
						runtimeIdentity,
						reason: terminalReason,
					}),
				);
				return;
			}
		}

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

	if (!isCurrentLoad()) {
		return;
	}

	try {
		await dispatch(drainPendingDeviceToIdentitiesLocalSources());
	} catch (error) {
		log.error("drain-pending-local-sources-failed", { error });
	}

	if (!isCurrentLoad()) {
		return;
	}

	dispatch(materializePushIntent());
	dispatch(shellActions.identitySessionCleared());
};




function isReauthAttemptCurrent(
	session: IdentitySessionStatus,
	pubkey: string,
	seq: number,
): boolean {
	return (
		seq === reauthAttemptSeq &&
		session.kind === "sanctum-reauth" &&
		session.runtimeIdentity.pubkey === pubkey
	);
}

export const completeSanctumReauth =
	(tokensData: TokensData): AppThunk<Promise<void>> =>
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

			const attemptSeq = ++reauthAttemptSeq;
			const isCurrentAttempt = () =>
				isReauthAttemptCurrent(
					selectIdentitySession(getState()),
					runtimeIdentity.pubkey,
					attemptSeq,
				);
			const tokensBeforeReauth = await readSanctumTokens(runtimeIdentity.pubkey).catch(() => null);
			const verifiedTokens = await verifySanctumTokensInMemory(
				runtimeIdentity.pubkey,
				tokensData,
			);

			if (!isCurrentAttempt()) {
				return;
			}

			let abortedForStaleAttempt = false;
			await writeSanctumTokensIf(
				runtimeIdentity.pubkey,
				verifiedTokens,
				(onDisk) => {
					if (!isCurrentAttempt()) {
						abortedForStaleAttempt = true;
						return false;
					}
					if (onDisk && isStoredSanctumTokenNewer(onDisk, verifiedTokens)) {
						return false;
					}
					if (
						onDisk &&
						onDisk.refresh_token !== tokensBeforeReauth?.refresh_token &&
						onDisk.refresh_token !== verifiedTokens.refresh_token &&
						onDisk.refresh_expires_at >= verifiedTokens.refresh_expires_at &&
						onDisk.expires_at >= verifiedTokens.expires_at
					) {
						return false;
					}
					return true;
				},
			);

			if (abortedForStaleAttempt || !isCurrentAttempt()) {
				return;
			}

			clearSanctumIdentitySdk(runtimeIdentity.pubkey);
			dispatch(clearSanctumReauthRequired({ pubkey: runtimeIdentity.pubkey }));
			await dispatch(completeShellIdentityLoad(runtimeIdentity));
		};



const verifySanctumSession =
	(
		runtimeIdentity: ScopedRuntimeIdentity,
	): AppThunk<Promise<SanctumVerificationResult>> =>
		async (_dispatch, getState) => {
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
				const tokens = await readSanctumTokens(runtimeIdentity.pubkey);
				if (!tokens) {
					return {
						kind: "reauth-required",
						reason: formatSanctumReauthReason(identity.reauthReason),
					};
				}

				await getIdentityNostrApi(runtimeIdentity);
				const tokensAfter = await readSanctumTokens(runtimeIdentity.pubkey);
				if (!tokensAfter) {
					const latest = getState().identitiesRegistry.entities[runtimeIdentity.pubkey];
					const latestReason =
						latest?.type === IdentityType.SANCTUM ? latest.reauthReason : undefined;
					return {
						kind: "reauth-required",
						reason: formatSanctumReauthReason(latestReason),
					};
				}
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
		};

