import { resetClientsCluster } from "@/Api/nostr";
import dLogger from "@/Api/helpers/debugLog";
import { getDeviceId } from "@/constants";
import { createDeferred } from "@/lib/deferred";
import { identityActions } from "@/State/scoped/backups/identity/slice";
import { sourcesActions } from "@/State/scoped/backups/sources/slice";
import type { AppThunk, AppThunkDispatch } from "@/State/store/store";
import type { ScopedRuntimeIdentity } from "@/shell/types";
import { appApi } from "../../api/api";
import { identityUnloaded } from "../../listeners/actions";
import { unwrapDataKeyWithNip44 } from "../helpers/datakey";
import { getIdentityNostrApi } from "../helpers/identityNostrApi";
import { clearSanctumIdentitySdk } from "../helpers/sanctumIdentitySdkManager";
import { identitiesRegistryActions, selectActiveIdentity } from "../slice";
import { resolveWrappedDataKeyCiphertext } from "../helpers/platformSecretStorage";
import { IdentityType, type PendingSourceDoc } from "../types";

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

export const switchIdentity = (toIdentity: ScopedRuntimeIdentity): AppThunk<Promise<void>> => {
	return async (dispatch, getState, { mountScope }) => {

		const log = dLogger.withContext({
			procedure: "switch-identity",
			data: { pubkey: toIdentity.pubkey }
		});

		log.info("started");

		const state = getState();
		const currentIdentity = selectActiveIdentity(state);


		if (currentIdentity?.pubkey === toIdentity.pubkey) {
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

		const unwrappedDataKey = await unwrapDataKeyWithNip44({
			pubkey: toIdentity.pubkey,
			api: identityNostrApi,
			wrappedDataKeyCiphertext: await resolveWrappedDataKeyCiphertext(fromRegistry),
		});

		await mountScope({
			scopeId: toIdentity.pubkey,
			dataKey: unwrappedDataKey,
			runtimeIdentity: toIdentity,
		}, {
			beforeCommit: () => dispatch(tearDownCurrentIdentity()),
		});


		if (fromRegistry.pendingSourceDocs !== undefined) {
			adoptPendingSourceDocs(dispatch, fromRegistry.pendingSourceDocs, toIdentity.pubkey);
		}

		dispatch(identityActions.initIdentityDoc({
			identity_pubkey: toIdentity.pubkey,
			by: getDeviceId(),
		}));

		dispatch(identitiesRegistryActions.setLastActiveIdentityId({ pubkey: toIdentity.pubkey }));
		dLogger.setIdentityContext({ identityPubkey: toIdentity.pubkey, identityType: toIdentity.type });

	}
}

function adoptPendingSourceDocs(
	dispatch: AppThunkDispatch,
	docs: PendingSourceDoc[],
	pubkey: string,
) {
	for (const sourceDoc of docs) {
		const { vanity_name, ...source } = sourceDoc;
		dispatch(sourcesActions._createDraftDoc({
			sourceId: source.source_id,
			draft: source,
		}));
		if (vanity_name) {
			dispatch(sourcesActions.setVanityName({
				sourceId: source.source_id,
				vanityName: vanity_name,
			}));
		}
	}

	dispatch(identitiesRegistryActions.clearPendingSourceDocs({ pubkey }));
}

