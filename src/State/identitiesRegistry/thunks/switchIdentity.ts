import { resetClientsCluster } from "@/Api/nostr";
import dLogger from "@/Api/helpers/debugLog";
import { getDeviceId } from "@/constants";
import { createDeferred } from "@/lib/deferred";
import { identityActions, selectIdentityDraft } from "@/State/scoped/backups/identity/slice";
import type { AppThunk, AppThunkDispatch, RootState } from "@/State/store/store";
import type { ScopedRuntimeIdentity } from "@/shell/types";
import {
	applyMigratedSourceDocs,
	getSourcesFromLegacyRemoteBackup,
	migrateLegacySourcesToDocs,
} from "@/shell/migrations/deviceToIdentities/legacySources";
import { appApi } from "../../api/api";
import { identityUnloaded } from "../../listeners/actions";
import { unwrapDataKeyWithNip44 } from "../helpers/datakey";
import { getActiveIdentityNostrApi, getIdentityNostrApi } from "../helpers/identityNostrApi";
import { fetchNip78Event } from "../helpers/nostr";
import { identityDocDtag } from "../helpers/processDocs";
import { clearSanctumIdentitySdk } from "../helpers/sanctumIdentitySdkManager";
import { identitiesRegistryActions, selectActiveIdentity } from "../slice";
import { resolveWrappedDataKeyCiphertext } from "../helpers/platformSecretStorage";
import { IdentityType } from "../types";

export const tearDownCurrentIdentity = (): AppThunk<Promise<void>> => {
	return async (dispatch, getState) => {
		const state = getState();
		const currentIdentity = selectActiveIdentity(state);

		if (!currentIdentity || !state.scoped) {
			return;
		}

		const log = dLogger.withContext({
			procedure: "unload-active-identity",
			data: { pubkey: currentIdentity.pubkey },
		});
		log.info("started");

		dispatch(appApi.util.resetApiState());
		dLogger.removeIdentityContext();

		const deferred = createDeferred<void>();
		dispatch(identityUnloaded({ deferred }));
		await deferred;

		await resetClientsCluster();

		if (currentIdentity.type === IdentityType.SANCTUM) {
			clearSanctumIdentitySdk(currentIdentity.pubkey);
		}

		log.info("completed");
	};
};

export class StaleIdentitySwitchError extends Error {
	constructor() {
		super("Identity switch was superseded");
		this.name = "StaleIdentitySwitchError";
	}
}

export type SwitchIdentityOptions = {
	shouldCommit?: () => boolean;
};

const pendingMountsByHost = new WeakMap<object, number>();
const activeAttemptByHost = new WeakMap<object, Map<string, number>>();
let nextSwitchAttemptId = 0;

function getPendingMounts(mountScope: object): number {
	return pendingMountsByHost.get(mountScope) ?? 0;
}

function claimSwitchAttempt(mountScope: object, pubkey: string): number {
	let map = activeAttemptByHost.get(mountScope);
	if (!map) {
		map = new Map<string, number>();
		activeAttemptByHost.set(mountScope, map);
	}
	const attemptId = ++nextSwitchAttemptId;
	map.set(pubkey, attemptId);
	return attemptId;
}

function isLatestSwitchAttempt(mountScope: object, pubkey: string, attemptId: number): boolean {
	return activeAttemptByHost.get(mountScope)?.get(pubkey) === attemptId;
}

function releaseSwitchAttempt(mountScope: object, pubkey: string, attemptId: number): void {
	const map = activeAttemptByHost.get(mountScope);
	if (map?.get(pubkey) === attemptId) {
		map.delete(pubkey);
	}
}

export const switchIdentity = (
	toIdentity: ScopedRuntimeIdentity,
	options?: SwitchIdentityOptions,
): AppThunk<Promise<void>> => {
	return async (dispatch, getState, { mountScope, clearScopeIfActive }) => {

		const log = dLogger.withContext({
			procedure: "switch-identity",
			data: { pubkey: toIdentity.pubkey }
		});

		const isCurrent = () => !options?.shouldCommit || options.shouldCommit();
		const assertCurrent = () => {
			if (!isCurrent()) {
				throw new StaleIdentitySwitchError();
			}
		};

		log.info("started");

		const state = getState();
		const currentIdentity = selectActiveIdentity(state);

		if (
			getPendingMounts(mountScope) === 0 &&
			currentIdentity?.pubkey === toIdentity.pubkey &&
			selectIdentityDraft(state) !== undefined
		) {
			log.debug("aborted-same-pubkey");
			return;
		}

		const fromRegistry = state.identitiesRegistry.entities[toIdentity.pubkey]
		if (!fromRegistry || fromRegistry.type !== toIdentity.type) {
			log.error("switch-to-nonexisting-identity");
			throw new Error("Identity does not exist");
		}

		// Will throw if identity isn"t healthy (nostr extension issues, sanctum session issues)
		const identityNostrApi = await getIdentityNostrApi(toIdentity);
		assertCurrent();

		const unwrappedDataKey = await unwrapDataKeyWithNip44({
			pubkey: toIdentity.pubkey,
			api: identityNostrApi,
			wrappedDataKeyCiphertext: await resolveWrappedDataKeyCiphertext(fromRegistry),
		});
		assertCurrent();

		const attemptId = claimSwitchAttempt(mountScope, toIdentity.pubkey);
		try {
			pendingMountsByHost.set(mountScope, getPendingMounts(mountScope) + 1);
			try {
				await mountScope({
					scopeId: toIdentity.pubkey,
					dataKey: unwrappedDataKey,
					runtimeIdentity: toIdentity,
				}, {
					beforeCommit: async ({ clearActiveScope }) => {
						assertCurrent();
						try {
							await dispatch(tearDownCurrentIdentity());
						} catch (error) {
							clearActiveScope();
							throw error;
						}
						if (options?.shouldCommit && !options.shouldCommit()) {
							clearActiveScope();
							throw new StaleIdentitySwitchError();
						}
					},
					assertCommit: assertCurrent,
				});
			} finally {
				const remaining = getPendingMounts(mountScope) - 1;
				if (remaining <= 0) {
					pendingMountsByHost.delete(mountScope);
				} else {
					pendingMountsByHost.set(mountScope, remaining);
				}
			}

			assertCurrent();
			await reconcileMissingIdentityDoc(dispatch, getState, log, toIdentity.pubkey, isCurrent);
			assertCurrent();

			dispatch(identitiesRegistryActions.setLastActiveIdentityId({ pubkey: toIdentity.pubkey }));
			dLogger.setIdentityContext({ identityPubkey: toIdentity.pubkey, identityType: toIdentity.type });
		} catch (error) {
			await clearUninitializedScope(
				dispatch,
				getState,
				mountScope,
				clearScopeIfActive,
				toIdentity.pubkey,
				attemptId,
			);
			throw error;
		} finally {
			releaseSwitchAttempt(mountScope, toIdentity.pubkey, attemptId);
		}

	}
}

async function clearUninitializedScope(
	dispatch: AppThunkDispatch,
	getState: () => RootState,
	mountScope: object,
	clearScopeIfActive: (
		scopeId: string,
		beforeClear?: () => Promise<boolean> | boolean,
	) => Promise<boolean>,
	expectedPubkey: string,
	attemptId: number,
): Promise<void> {
	const shouldStillClear = () =>
		isLatestSwitchAttempt(mountScope, expectedPubkey, attemptId) &&
		getState().scoped?.runtimeIdentity.pubkey === expectedPubkey &&
		selectIdentityDraft(getState()) === undefined;

	if (!shouldStillClear()) {
		return;
	}
	await clearScopeIfActive(expectedPubkey, async () => {
		if (!shouldStillClear()) {
			return false;
		}
		await dispatch(tearDownCurrentIdentity()).catch(() => undefined);
		return true;
	}).catch(() => undefined);
}

async function reconcileMissingIdentityDoc(
	dispatch: AppThunkDispatch,
	getState: () => RootState,
	log: ReturnType<typeof dLogger.withContext>,
	expectedPubkey: string,
	isCurrent: () => boolean,
) {
	const isStillActive = () =>
		isCurrent() && getState().scoped?.runtimeIdentity.pubkey === expectedPubkey;

	if (!isStillActive() || selectIdentityDraft(getState()) !== undefined) return;

	try {
		const identityApi = await getActiveIdentityNostrApi(getState);
		if (!isStillActive()) return;
		const identityDoc = await fetchNip78Event(identityApi, identityDocDtag);
		if (!isStillActive()) return;
		if (identityDoc) {
			log.info("found-remote-identity-doc");
		} else {
			const remoteLegacySources = await getSourcesFromLegacyRemoteBackup(identityApi);
			if (!isStillActive()) return;
			const legacySourceDocs = migrateLegacySourcesToDocs(remoteLegacySources);
			if (legacySourceDocs.length) {
				if (!isStillActive()) return;
				log.info("importing-legacy-sources", { data: { count: legacySourceDocs.length } });
				applyMigratedSourceDocs(dispatch, legacySourceDocs);
			}
		}
	} catch (error) {
		log.error("identity-doc-lookup-failed", { error });
	}

	if (!isStillActive()) return;
	const pubkey = getState().scoped?.runtimeIdentity.pubkey;
	if (!pubkey || pubkey !== expectedPubkey || selectIdentityDraft(getState()) !== undefined) return;
	log.debug("init-identity-doc");
	dispatch(identityActions.initIdentityDoc({ identity_pubkey: pubkey, by: getDeviceId() }));
}

