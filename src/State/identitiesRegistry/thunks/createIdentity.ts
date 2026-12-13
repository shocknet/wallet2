import dLogger from "@/Api/helpers/debugLog";
import {
	fetchLegacyRemoteSources,
	migrateToDocs,
} from "@/shell/migrations/deviceToIdentities";
import type { ScopedRuntimeIdentity } from "@/shell/types";
import type { AppThunk, RootState } from "@/State/store/store";
import { hexToBytes } from "@noble/hashes/utils";
import { getPublicKey } from "nostr-tools";
import { appStateActions } from "../../appState/slice";
import { generateAndWrapDataKey } from "../helpers/datakey";
import {
	getIdentityNostrApi,
	getLocalKeysIdentityApi,
	getNostrExtensionIdentityApi,
	type IdentityNostrApi,
} from "../helpers/identityNostrApi";
import { fetchNip78Event } from "../helpers/nostr";
import {
	toLocalPrivateKeyStorage,
	toWrappedDataKeyStorage,
} from "../helpers/platformSecretStorage";
import { identityDocDtag } from "../helpers/processDocs";
import { identitiesRegistryActions } from "../slice";
import { IdentityType, type Identity, type PendingSourceDoc } from "../types";

export type CreateIdentityInput =
	| { type: IdentityType.LOCAL_KEY; privkey: string; label: string; relays: string[]; userPassword?: string }
	| { type: IdentityType.SANCTUM; pubkey: string; label: string }
	| { type: IdentityType.NIP07; label: string; relays: string[] };

export const createIdentity = (
	input: CreateIdentityInput,
	localDocs: PendingSourceDoc[] = [],
): AppThunk<Promise<ScopedRuntimeIdentity>> => {
	return async (dispatch, getState) => {
		const unlockedAtMs = Date.now();
		const { identity, runtime } = await buildIdentity(input, getState, unlockedAtMs);

		const log = dLogger.withContext({
			procedure: "create-identity",
			data: { pubkey: identity.pubkey, identityType: identity.type },
		});
		if (getState().identitiesRegistry.entities[identity.pubkey]) {
			log.error("identity-already-exists");
			throw new Error("This identity already exists.");
		}

		const api = await getIdentityNostrApi(runtime);
		try {
			const remoteDocs = await resolveLegacyBackupSources(api);
			identity.pendingSourceDocs = [...localDocs, ...remoteDocs];
		} catch (error) {
			log.error("legacy-source-lookup-failed", { error });
			throw error;
		}

		dispatch(identitiesRegistryActions._createNewIdentity({ identity }));
		dispatch(appStateActions.setAppBootstrapped());
		return runtime;
	};
};

async function resolveLegacyBackupSources(api: IdentityNostrApi): Promise<PendingSourceDoc[]> {
	const identityDoc = await fetchNip78Event(api, identityDocDtag);
	if (identityDoc) return [];

	return migrateToDocs(await fetchLegacyRemoteSources(api, undefined));
}

function sanctumIdentityRecord(
	pubkey: string,
	label: string,
	wrappedDataKey: Awaited<ReturnType<typeof toWrappedDataKeyStorage>>,
	unlockedAtMs: number,
): { identity: Identity; runtime: ScopedRuntimeIdentity } {
	return {
		identity: {
			type: IdentityType.SANCTUM,
			pubkey,
			label,
			wrappedDataKey,
			createdAt: unlockedAtMs,
		},
		runtime: {
			type: IdentityType.SANCTUM,
			pubkey,
			unlockedAtMs,
		},
	};
}

async function buildAdoptedSanctumIdentity(
	pubkey: string,
	label: string,
	getState: () => RootState,
	unlockedAtMs: number,
): Promise<{ identity: Identity; runtime: ScopedRuntimeIdentity }> {
	if (getState().identitiesRegistry.entities[pubkey]) {
		throw new Error("This identity already exists.");
	}
	const nostrApi = await getIdentityNostrApi({
		type: IdentityType.SANCTUM,
		pubkey,
		unlockedAtMs,
	});
	const wrappedDataKey = await toWrappedDataKeyStorage(
		pubkey,
		await generateAndWrapDataKey(pubkey, nostrApi),
	);
	return sanctumIdentityRecord(pubkey, label, wrappedDataKey, unlockedAtMs);
}

async function buildIdentity(
	input: CreateIdentityInput,
	getState: () => RootState,
	unlockedAtMs: number,
): Promise<{ identity: Identity; runtime: ScopedRuntimeIdentity }> {
	switch (input.type) {
		case IdentityType.LOCAL_KEY: {
			const pubkey = getPublicKey(hexToBytes(input.privkey));
			const nostrApi = await getLocalKeysIdentityApi(
				{ publicKey: pubkey, privateKey: input.privkey },
				input.relays,
			);
			const wrappedDataKeyCiphertext = await generateAndWrapDataKey(pubkey, nostrApi);
			const [wrappedDataKey, localSecret] = await Promise.all([
				toWrappedDataKeyStorage(pubkey, wrappedDataKeyCiphertext),
				toLocalPrivateKeyStorage(pubkey, input.privkey, input.userPassword),
			]);

			return {
				identity: {
					type: IdentityType.LOCAL_KEY,
					pubkey,
					label: input.label,
					relays: input.relays,
					wrappedDataKey,
					localSecret,
					createdAt: unlockedAtMs,
				},
				runtime: {
					type: IdentityType.LOCAL_KEY,
					pubkey,
					privateKey: input.privkey,
					relays: input.relays,
					unlockedAtMs,
				},
			};
		}
		case IdentityType.SANCTUM:
			return buildAdoptedSanctumIdentity(input.pubkey, input.label, getState, unlockedAtMs);
		case IdentityType.NIP07: {
			const nostrIdentityApi = await getNostrExtensionIdentityApi();
			const pubkey = await nostrIdentityApi.getPublicKey();
			const wrappedDataKeyCiphertext = await generateAndWrapDataKey(pubkey, nostrIdentityApi);
			const wrappedDataKey = await toWrappedDataKeyStorage(pubkey, wrappedDataKeyCiphertext);

			return {
				identity: {
					type: IdentityType.NIP07,
					pubkey,
					label: input.label,
					relays: input.relays,
					wrappedDataKey,
					createdAt: unlockedAtMs,
				},
				runtime: {
					type: IdentityType.NIP07,
					pubkey,
					unlockedAtMs,
					relays: input.relays,
				},
			};
		}
	}
}
