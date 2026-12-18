import { hexToBytes } from "@noble/hashes/utils";
import { getPublicKey } from "nostr-tools";
import { createSanctumDK, type TokensData } from "sanctum-sdk";
import {
	exportAesGcmKey,
	generateAesGcmKey,
	importAesGcmKey,
} from "@/lib/aesGcm";
import { base64urlDecode, base64urlEncode } from "@/lib/base64url";
import { SANCTUM_URL } from "@/constants";
import { getExtentionsWithRetries } from "@/lib/nip07Extension";
import {
	getLocalKeysIdentityApi,
	getNostrExtensionIdentityApi,
} from "@/State/identitiesRegistry/helpers/identityNostrApi";
import {
	toLocalPrivateKeyStorage,
	toWrappedDataKeyStorage,
} from "@/State/identitiesRegistry/helpers/platformSecretStorage";
import { readSanctumTokens } from "@/State/identitiesRegistry/helpers/sanctumTokensStore";
import { createTokenAdapter } from "@/State/identitiesRegistry/helpers/sanctumSignIn";
import { identitiesRegistryActions } from "@/State/identitiesRegistry/slice";
import {
	IdentityType,
	type Identity,
	type PendingSourceDoc,
} from "@/State/identitiesRegistry/types";
import { persistor, store, type AppThunkDispatch } from "@/State/store/store";
import {
	DeviceToIdentitiesMigrationError,
	SanctumLegacyUpgradeRefusedError,
	upgradeLegacySanctumAccessToken,
} from "../../deviceToIdentities";
import { SecureIdentitiesMigrationError } from "../errors";
import type { IdentityV0 } from "../identityV0";
import { removePendingV0Identity } from "../resume/pendingBag";
import {
	encryptIdentityScopedSlices,
	readTopicIdsFromPlaintextSources,
} from "../scopedEncrypt";
import {
	deleteMigrationJournal,
	readMigrationJournal,
	writeMigrationJournal,
	type MigrationJournal,
} from "./journal";

const cannotUpgradeDetail = "This profile cannot be upgraded safely and will be removed if you continue.";

function sanctumUpgradeFailure(pubkey: string, error: unknown): SecureIdentitiesMigrationError {
	if (error instanceof SanctumLegacyUpgradeRefusedError) {
		return new SecureIdentitiesMigrationError(
			"Could not upgrade Sanctum access",
			error.message,
			pubkey,
			["drop"],
			{ detail: cannotUpgradeDetail, cause: error },
		);
	}

	if (error instanceof DeviceToIdentitiesMigrationError && error.title === "Could not reach Sanctum") {
		return new SecureIdentitiesMigrationError(
			"Could not reach Sanctum",
			"Sanctum could not be reached to upgrade this profile’s access.",
			pubkey,
			["retry"],
			{ detail: "Check your connection and try again.", cause: error },
		);
	}

	return new SecureIdentitiesMigrationError(
		"Could not upgrade Sanctum access",
		error instanceof Error ? error.message : String(error),
		pubkey,
		["retry", "drop"],
		{ cause: error },
	);
}

/**
 * Turn one bagged version-0 identity into a secure registry record.
 * The data key is written before any slice is encrypted, and the bag entry
 * is removed only after that secure record has been flushed.
 */
export async function migratePendingIdentity(
	identity: IdentityV0,
	dispatch: AppThunkDispatch,
): Promise<void> {
	if (identity.type === IdentityType.SANCTUM) {
		await ensureSanctumTokens(identity);
	}

	const journal = await ensureJournal(identity);
	const dataKey = await importAesGcmKey(base64urlDecode(journal.dataKey));
	await encryptIdentityScopedSlices({ pubkey: identity.pubkey, dataKey });

	const secureIdentity = await secureRecord(identity, journal);
	dispatch(identitiesRegistryActions._upsertIdentity({ identity: secureIdentity }));
	for (const topic of journal.topics) {
		dispatch(identitiesRegistryActions.setTopicIdIndex({
			identityId: secureIdentity.pubkey,
			topicId: topic.topicId,
			sourceId: topic.sourceId,
		}));
	}

	await persistor.flush();
	await removePendingV0Identity(identity.pubkey);
	await deleteMigrationJournal(identity.pubkey);
}

async function ensureJournal(identity: IdentityV0): Promise<MigrationJournal> {
	const existing = await readMigrationJournal(identity.pubkey);
	if (existing) {
		return existing;
	}

	const topics = await readTopicIdsFromPlaintextSources(identity.pubkey);
	const dataKey = await generateAesGcmKey();
	const encodedKey = base64urlEncode(await exportAesGcmKey(dataKey));
	const wrappedDataKeyCiphertext = await wrapDataKey(identity, encodedKey);
	const journal: MigrationJournal = {
		dataKey: encodedKey,
		wrappedDataKeyCiphertext,
		topics,
	};
	await writeMigrationJournal(identity.pubkey, journal);
	return journal;
}

async function wrapDataKey(identity: IdentityV0, encodedKey: string): Promise<string> {
	switch (identity.type) {
		case IdentityType.LOCAL_KEY:
			return wrapLocalKey(identity, encodedKey);
		case IdentityType.SANCTUM:
			return wrapSanctum(identity, encodedKey);
		case IdentityType.NIP07:
			return wrapNip07(identity, encodedKey);
		default:
			throw new SecureIdentitiesMigrationError(
				"This profile cannot be upgraded",
				"Unsupported identity type for secure migration.",
				(identity as IdentityV0).pubkey,
				["drop"],
				{ detail: cannotUpgradeDetail },
			);
	}
}

async function wrapLocalKey(
	identity: Extract<IdentityV0, { type: IdentityType.LOCAL_KEY }>,
	encodedKey: string,
): Promise<string> {
	const derivedPubkey = getPublicKey(hexToBytes(identity.privkey));
	if (derivedPubkey !== identity.pubkey) {
		throw new SecureIdentitiesMigrationError(
			"Local key does not match this profile",
			"Local private key does not match this identity’s public key.",
			identity.pubkey,
			["drop"],
			{ detail: cannotUpgradeDetail },
		);
	}

	try {
		const localApi = await getLocalKeysIdentityApi(
			{ publicKey: identity.pubkey, privateKey: identity.privkey },
			identity.relays,
		);
		return await localApi.encrypt(identity.pubkey, encodedKey);
	} catch (error) {
		throw new SecureIdentitiesMigrationError(
			"Could not secure profile encryption key",
			error instanceof Error ? error.message : "Failed to wrap data key for local identity.",
			identity.pubkey,
			["retry"],
			{ cause: error },
		);
	}
}

async function ensureSanctumTokens(
	identity: Extract<IdentityV0, { type: IdentityType.SANCTUM }>,
): Promise<void> {
	if (await readSanctumTokens(identity.pubkey)) {
		return;
	}
	if (!identity.accessToken) {
		throw new SecureIdentitiesMigrationError(
			"Sanctum access token missing",
			"Sanctum identity is missing its legacy access token.",
			identity.pubkey,
			["drop"],
		);
	}

	let tokensData: TokensData;
	try {
		tokensData = await upgradeLegacySanctumAccessToken(identity.accessToken);
	} catch (error) {
		throw sanctumUpgradeFailure(identity.pubkey, error);
	}

	await withSanctum(identity.pubkey, tokensData, async () => undefined);
}

async function wrapSanctum(
	identity: Extract<IdentityV0, { type: IdentityType.SANCTUM }>,
	encodedKey: string,
): Promise<string> {
	const tokensData = await readSanctumTokens(identity.pubkey);
	if (!tokensData) {
		throw new SecureIdentitiesMigrationError(
			"Sanctum access token missing",
			"Sanctum session was cleared before it could be stored.",
			identity.pubkey,
			["drop"],
		);
	}

	try {
		return await withSanctum(
			identity.pubkey,
			tokensData,
			(api) => api.encrypt(identity.pubkey, encodedKey),
		);
	} catch (error) {
		if (error instanceof SecureIdentitiesMigrationError) throw error;
		throw new SecureIdentitiesMigrationError(
			"Could not secure profile encryption key",
			error instanceof Error ? error.message : "Failed to wrap data key for Sanctum identity.",
			identity.pubkey,
			["retry"],
			{ cause: error },
		);
	}
}

async function withSanctum<T>(
	pubkey: string,
	tokensData: TokensData,
	run: (api: { encrypt: (pubkey: string, plaintext: string) => Promise<string> }) => Promise<T>,
): Promise<T> {
	const holder = createTokenAdapter(tokensData);
	const sdk = createSanctumDK({
		url: SANCTUM_URL,
		tokenDataAdapter: holder.adapter,
	});

	try {
		const wirePublicKey = await sdk.api.getPublicKey();
		const latest = holder.latest();
		if (wirePublicKey !== pubkey) {
			if (latest && store.getState().identitiesRegistry.entities[wirePublicKey]) {
				await holder.persist(wirePublicKey, sdk);
			}
			throw new SecureIdentitiesMigrationError(
				"Sanctum account does not match this profile",
				"Sanctum session does not match this identity’s public key.",
				pubkey,
				["drop"],
				{ detail: cannotUpgradeDetail },
			);
		}
		if (!latest) {
			throw new SecureIdentitiesMigrationError(
				"Sanctum access token missing",
				"Sanctum session was cleared before it could be stored.",
				pubkey,
				["drop"],
			);
		}
		await holder.persist(pubkey, sdk);
		return await run(sdk.api);
	} finally {
		await sdk.destroy();
	}
}

async function wrapNip07(
	identity: Extract<IdentityV0, { type: IdentityType.NIP07 }>,
	encodedKey: string,
): Promise<string> {
	const ext = await getExtentionsWithRetries();
	if (!ext) {
		throw new SecureIdentitiesMigrationError(
			"Nostr extension not available",
			"No Nostr browser extension was detected.",
			identity.pubkey,
			["retry"],
			{ detail: "Install or unlock your Nostr extension, then try again." },
		);
	}

	const extensionApi = await getNostrExtensionIdentityApi();
	const extensionKey = await extensionApi.getPublicKey();
	if (extensionKey !== identity.pubkey) {
		throw new SecureIdentitiesMigrationError(
			"Extension profile mismatch",
			"The active Nostr extension account does not match this profile.",
			identity.pubkey,
			["retry", "drop"],
			{
				detail: "Switch the extension to this profile’s account and try again, or remove this profile and continue.",
			},
		);
	}

	try {
		return await extensionApi.encrypt(identity.pubkey, encodedKey);
	} catch (error) {
		if (error instanceof SecureIdentitiesMigrationError) throw error;
		throw new SecureIdentitiesMigrationError(
			"Could not secure profile encryption key",
			error instanceof Error ? error.message : "Failed to wrap data key for extension identity.",
			identity.pubkey,
			["retry"],
			{ cause: error },
		);
	}
}

async function secureRecord(
	identity: IdentityV0,
	journal: MigrationJournal,
): Promise<Identity> {
	const wrappedDataKey = await toWrappedDataKeyStorage(
		identity.pubkey,
		journal.wrappedDataKeyCiphertext,
	);
	const carried = carriedFields(identity);

	switch (identity.type) {
		case IdentityType.LOCAL_KEY:
			return {
				...carried,
				type: IdentityType.LOCAL_KEY,
				relays: identity.relays,
				wrappedDataKey,
				localSecret: await toLocalPrivateKeyStorage(identity.pubkey, identity.privkey),
			};
		case IdentityType.SANCTUM:
			return {
				...carried,
				type: IdentityType.SANCTUM,
				wrappedDataKey,
			};
		case IdentityType.NIP07:
			return {
				...carried,
				type: IdentityType.NIP07,
				relays: identity.relays,
				wrappedDataKey,
			};
	}
}

function carriedFields(identity: IdentityV0): {
	pubkey: string;
	label: string;
	createdAt: number;
	lastUsedAt?: number;
	pendingSourceDocs?: PendingSourceDoc[];
} {
	const pendingSourceDocs = (identity as { pendingSourceDocs?: PendingSourceDoc[] }).pendingSourceDocs;
	return {
		pubkey: identity.pubkey,
		label: identity.label,
		createdAt: identity.createdAt,
		...(identity.lastUsedAt !== undefined ? { lastUsedAt: identity.lastUsedAt } : {}),
		...(pendingSourceDocs !== undefined ? { pendingSourceDocs } : {}),
	};
}

