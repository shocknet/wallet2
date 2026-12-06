
import { type UnsignedEvent, type Event, nip44, finalizeEvent } from "nostr-tools";
import { NostrKeyPair } from "@/Api/nostrHandler";
import { hexToBytes } from "@noble/hashes/utils";
import { NOSTR_RELAYS, SANCTUM_URL } from "@/constants";
import { normalizeWsUrl } from "@/lib/url";
import { IdentityType } from "../types";
import { getExtentionsWithRetries } from "@/lib/nip07Extension";
import store, { type RootState } from "@/State/store/store";
import { clearSanctumReauthRequired, markSanctumReauthRequired } from "../identitySyncThunks";
import {
	createSanctumTokenDataAdapter,
	readSanctumTokens,
	type ScopedTokenDataAdapter,
} from "./sanctumTokensStore";
import {
	createSanctumDK,
	ErrorCode,
	SanctumDKError,
	type SanctumApi,
	type TokenDataAdapter,
	type TokensData,
} from "sanctum-sdk";
import {
	clearSanctumIdentitySdk,
	getOrCreateSanctumIdentitySdk,
} from "./sanctumIdentitySdkManager";
import { ScopedRuntimeIdentity } from "@/shell/types";


export function adaptSanctumDKApiToIdentityNostrApi(api: SanctumApi): IdentityNostrApi {
	return {
		getPublicKey: () => api.getPublicKey(),
		getRelays: () => api.getRelays(),
		encrypt: (pubkey, plaintext) => api.encrypt(plaintext, pubkey),
		decrypt: (pubkey, ciphertext) => api.decrypt(ciphertext, pubkey),
		signEvent: async (unsigned) => {
			const signed = await api.signEvent(JSON.stringify(unsigned));
			return JSON.parse(signed) as Event;
		},
	};
}


export interface IdentityNostrApi {
	getPublicKey: () => Promise<string>
	signEvent: (e: UnsignedEvent) => Promise<Event>
	getRelays: () => Promise<Record<string, { read: boolean, write: boolean }>>
	encrypt(pubkey: string, plaintext: string): Promise<string>
	decrypt(pubkey: string, ciphertext: string): Promise<string>
}

function relaysToRecord(urls: string[]): Record<string, { read: boolean; write: boolean }> {
	return urls.reduce((acc: Record<string, { read: boolean; write: boolean }>, r) => {
		acc[r] = { read: true, write: true };
		return acc;
	}, {});
}

/** Extension is used for signing / NIP-04|44; relay list comes from the app identity, not the extension. */
export async function getNostrExtensionIdentityApi(
	pubkey?: string,
	relayUrls?: string[]
): Promise<IdentityNostrApi> {
	const ext = await getExtentionsWithRetries()
	if (!ext) {
		throw new Error("No or invalid nostr extension is installed on this browser");
	}
	if (!ext.nip44 || !ext.nip04) {
		throw new Error("This Nostr Extension does not implement nip04/nip44");
	}
	const nipx4 = (ext.nip44 || ext.nip04);

	const extensionKey = await ext.getPublicKey();
	if (pubkey && extensionKey !== pubkey) {
		throw new Error("Identity does not match this Nostr Extension profile");
	}

	const urls = relayUrls?.length ? relayUrls : NOSTR_RELAYS.map(normalizeWsUrl);

	return {
		decrypt: (pubkey, ciphertext) => nipx4.decrypt(pubkey, ciphertext),
		encrypt: (pubkey, plaintext) => nipx4.encrypt(pubkey, plaintext),
		getRelays: async () => relaysToRecord(urls),
		getPublicKey: async () => ext.getPublicKey(),
		signEvent: async (event) => ext.signEvent(event),
	}
}


export async function getLocalKeysIdentityApi(keys: NostrKeyPair, relays: string[]) {
	const api: IdentityNostrApi = {
		getPublicKey: async () => keys.publicKey,


		encrypt: async (pubkey, plaintext) => {
			const ck = nip44.getConversationKey(hexToBytes(keys.privateKey), pubkey)
			return nip44.encrypt(plaintext, ck);
		},

		decrypt: async (pubkey, ciphertext) => {
			const ck = nip44.getConversationKey(hexToBytes(keys.privateKey), pubkey)
			return nip44.decrypt(ciphertext, ck);
		},


		signEvent: async (unsigned) => finalizeEvent(unsigned, hexToBytes(keys.privateKey)),

		getRelays: async () => relays.reduce((acc: Record<string, { read: boolean; write: boolean }>, r) => {
			acc[r] = { read: true, write: true }
			return acc
		}, {}),
	};

	return api;
}

async function verifySanctumPubkey(
	pubkey: string,
	tokenDataAdapter: TokenDataAdapter,
	onReauthRequired?: (reason?: string) => void,
): Promise<IdentityNostrApi> {
	const sdk = getOrCreateSanctumIdentitySdk({
		pubkey,
		tokenDataAdapter,
		onReauthRequired,
	});

	const remoteKey = await sdk.api.getPublicKey();
	if (remoteKey !== pubkey) {
		clearSanctumIdentitySdk(pubkey);
		throw new Error("Identity does not match this Sanctum profile");
	}

	return adaptSanctumDKApiToIdentityNostrApi(sdk.api);
}

async function buildNonSanctumApi(identity: ScopedRuntimeIdentity): Promise<IdentityNostrApi> {
	switch (identity.type) {
		case IdentityType.NIP07:
			return getNostrExtensionIdentityApi(identity.pubkey, identity.relays);
		case IdentityType.LOCAL_KEY:
			return getLocalKeysIdentityApi(
				{ publicKey: identity.pubkey, privateKey: identity.privateKey },
				identity.relays,
			);
		default:
			throw new Error("Expected non-Sanctum identity");
	}
}


type SdkTokenWriteRecord = {
	seq: number;
	fromRefreshToken: string | null;
	tokens: TokensData;
};

const MAX_SDK_WRITE_HISTORY = 8;
const sanctumReauthEpoch = new Map<string, number>();
const sdkWriteHistory = new Map<string, SdkTokenWriteRecord[]>();
let sdkWriteSeq = 0;

function getSanctumReauthEpoch(pubkey: string): number {
	return sanctumReauthEpoch.get(pubkey) ?? 0;
}

function bumpSanctumReauthEpoch(pubkey: string): void {
	sanctumReauthEpoch.set(pubkey, getSanctumReauthEpoch(pubkey) + 1);
}

function createTrackedSanctumTokenAdapter(pubkey: string): ScopedTokenDataAdapter {
	const base = createSanctumTokenDataAdapter(pubkey);
	let lastReadRefreshToken: string | null = null;
	return {
		lockScope: base.lockScope,
		getTokenData: async () => {
			const data = await base.getTokenData();
			lastReadRefreshToken = data?.refresh_token ?? null;
			return data;
		},
		setTokenData: async (tokensData) => {
			const fromRefreshToken = lastReadRefreshToken;
			await base.setTokenData(tokensData);
			sdkWriteSeq += 1;
			const history = sdkWriteHistory.get(pubkey) ?? [];
			history.push({ seq: sdkWriteSeq, fromRefreshToken, tokens: tokensData });
			if (history.length > MAX_SDK_WRITE_HISTORY) {
				history.splice(0, history.length - MAX_SDK_WRITE_HISTORY);
			}
			sdkWriteHistory.set(pubkey, history);
			lastReadRefreshToken = tokensData.refresh_token;
		},
		clearTokenData: async () => {
			await base.clearTokenData();
			lastReadRefreshToken = null;
		},
	};
}

function isSameSanctumAccount(a: TokensData | null, b: TokensData | null): boolean {
	if (!a || !b) return false;
	return a.identifier === b.identifier && a.account_identifier === b.account_identifier;
}

function isVerifiedSdkRotationChain(
	pubkey: string,
	afterSeqExclusive: number,
	initial: TokensData | null,
	finalTokens: TokensData,
): boolean {
	if (!initial || !isSameSanctumAccount(initial, finalTokens)) return false;
	const history = sdkWriteHistory.get(pubkey);
	if (!history) return false;
	let expectedRefresh = initial.refresh_token;
	for (const entry of history) {
		if (entry.seq <= afterSeqExclusive) continue;
		if (
			entry.fromRefreshToken === expectedRefresh &&
			isSameSanctumAccount(initial, entry.tokens)
		) {
			expectedRefresh = entry.tokens.refresh_token;
			if (isSameSanctumGrant(entry.tokens, finalTokens)) {
				return true;
			}
		}
	}
	return false;
}

export async function verifySanctumTokensInMemory(
	expectedPubkey: string,
	tokensData: TokensData,
): Promise<TokensData> {
	let currentTokens: TokensData | null = tokensData;
	const sdk = createSanctumDK({
		url: SANCTUM_URL,
		tokenDataAdapter: {
			getTokenData: () => currentTokens,
			setTokenData: (next) => {
				currentTokens = next;
			},
			clearTokenData: () => {
				currentTokens = null;
			},
		},
	});

	try {
		const remoteKey = await sdk.api.getPublicKey();
		if (remoteKey !== expectedPubkey) {
			throw new Error("Identity does not match this Sanctum profile");
		}
		if (!currentTokens) {
			throw new Error("Sanctum session was cleared during verification");
		}
		return currentTokens;
	} finally {
		await sdk.destroy();
	}
}

function isSameSanctumGrant(a: TokensData | null, b: TokensData | null): boolean {
	if (!a || !b) return false;
	return (
		a.refresh_token === b.refresh_token &&
		a.access_token === b.access_token &&
		a.identifier === b.identifier &&
		a.account_identifier === b.account_identifier
	);
}

/**
 * Sanctum tokens are read and written on disk for this pubkey.
 * Create, unlock, and the ready app all use this same adapter.
 */
export async function getIdentityNostrApi(
	identity: ScopedRuntimeIdentity,
): Promise<IdentityNostrApi> {
	if (identity.type !== IdentityType.SANCTUM) {
		return buildNonSanctumApi(identity);
	}

	const onReauthRequired = (reason?: string) => {
		bumpSanctumReauthEpoch(identity.pubkey);
		store.dispatch(
			markSanctumReauthRequired({ pubkey: identity.pubkey, reason }),
		);
	};

	for (let attempt = 0; attempt < 2; attempt += 1) {
		const epochBefore = getSanctumReauthEpoch(identity.pubkey);
		const sdkWriteBefore = sdkWriteSeq;
		const tokensBefore = await readSanctumTokens(identity.pubkey);
		let api: IdentityNostrApi;
		try {
			api = await verifySanctumPubkey(
				identity.pubkey,
				createTrackedSanctumTokenAdapter(identity.pubkey),
				onReauthRequired,
			);
		} catch (error) {
			if (attempt === 0) {
				const tokensOnError = await readSanctumTokens(identity.pubkey);
				if (tokensOnError !== null && !isSameSanctumGrant(tokensBefore, tokensOnError)) {
					continue;
				}
			}
			throw error;
		}
		const tokensAfter = await readSanctumTokens(identity.pubkey);
		if (tokensAfter === null) {
			if (getSanctumReauthEpoch(identity.pubkey) !== epochBefore) {
				return api;
			}
			throw new SanctumDKError("Not authenticated", ErrorCode.NOT_AUTHENTICATED, false);
		}
		const verifiedViaOwnSdkRefresh = isVerifiedSdkRotationChain(
			identity.pubkey,
			sdkWriteBefore,
			tokensBefore,
			tokensAfter,
		);
		if (!isSameSanctumGrant(tokensBefore, tokensAfter) && !verifiedViaOwnSdkRefresh) {
			if (attempt === 0) {
				continue;
			}
			throw new Error("Sanctum session changed during verification");
		}
		const registryEntry = store.getState().identitiesRegistry.entities[identity.pubkey];
		if (
			getSanctumReauthEpoch(identity.pubkey) === epochBefore &&
			registryEntry?.type === IdentityType.SANCTUM &&
			registryEntry.reauthReason
		) {
			store.dispatch(clearSanctumReauthRequired({ pubkey: identity.pubkey }));
		}
		return api;
	}

	throw new Error("Sanctum session changed during verification");
}

export async function getActiveIdentityNostrApi(getState: () => RootState): Promise<IdentityNostrApi> {
	const runtimeIdentity = getState().scoped?.runtimeIdentity;
	if (!runtimeIdentity) {
		throw new Error("No active identity");
	}
	return getIdentityNostrApi(runtimeIdentity);
}
