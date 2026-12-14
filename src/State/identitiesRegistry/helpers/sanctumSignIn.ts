import {
	createSanctumDK,
	type SanctumDK,
	type TokenDataAdapter,
	type TokensData,
} from "sanctum-sdk";
import { SANCTUM_URL } from "@/constants";
import {
	adoptSanctumIdentitySdk,
	clearSanctumIdentitySdk,
} from "./sanctumIdentitySdkManager";
import {
	deleteSanctumTokens,
	readSanctumTokens,
	writeSanctumTokens,
} from "./sanctumTokensStore";

export const DIFFERENT_PROFILE_MESSAGE = "This Sanctum account belongs to a different profile.";

const SESSION_CLEARED_MESSAGE = "Sanctum session was cleared before it could be stored";

function createIsolatedLockScope(): string {
	const random = globalThis.crypto?.randomUUID?.()
		?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
	return `sign-in:${random}`;
}

export type SignInPurpose =
	| { kind: "create" }
	| { kind: "reauth"; profilePubkey: string };

export type SignInInstall =
	| { status: "ready"; pubkey: string; adopted: true }
	| { status: "different-profile"; pubkey: string; adopted: true };

export type SignInTokens = {
	adapter: TokenDataAdapter;
	latest(): TokensData | null;
	persist(pubkey: string, sdk: SanctumDK): Promise<void>;
};

/**
 * Memory until a pubkey is set. `persist` stores through `session.setTokenData`, so the SDK lock covers that write.
 * Later refreshes stay on this same slot. The SDK refresh path is what refuses a stale write.
 */
export function createTokenAdapter(
	initial: TokensData | null = null,
	pubkey: string | null = null,
): SignInTokens {
	let memory: TokensData | null = initial;
	let boundPubkey = pubkey;

	const adapter: TokenDataAdapter = {
		lockScope: pubkey ?? createIsolatedLockScope(),
		getTokenData: async () => {
			if (!boundPubkey) return memory;
			memory = await readSanctumTokens(boundPubkey);
			return memory;
		},
		setTokenData: async (tokens) => {
			memory = tokens;
			if (!boundPubkey) return;
			await writeSanctumTokens(boundPubkey, tokens);
		},
		clearTokenData: async () => {
			memory = null;
			if (!boundPubkey) return;
			await deleteSanctumTokens(boundPubkey);
		},
	};

	return {
		adapter,
		latest: () => memory,
		async persist(next, sdk) {
			boundPubkey = next;
			adapter.lockScope = next;
			if (!memory) return;
			await sdk.session.setTokenData(memory);
		},
	};
}

/** Durable adapter for a profile whose pubkey is already known. Shares the refresh lock for that pubkey. */
export function createPubkeyTokenAdapter(pubkey: string): TokenDataAdapter {
	return createTokenAdapter(null, pubkey).adapter;
}

/**
 * One client owns the sign-in. The refresh token is stored under the pubkey
 * Sanctum actually returned before the caller decides whether that profile is new.
 */
export async function installSignInSession(args: {
	sdk: SanctumDK;
	tokens: SignInTokens;
	purpose: SignInPurpose;
	isKnownProfile: (pubkey: string) => boolean;
}): Promise<SignInInstall> {
	const pubkey = await args.sdk.api.getPublicKey();
	if (!args.tokens.latest()) {
		throw new Error(SESSION_CLEARED_MESSAGE);
	}

	const expected = args.purpose.kind === "reauth" && pubkey === args.purpose.profilePubkey;
	const keep = args.purpose.kind === "create" || expected || args.isKnownProfile(pubkey);
	if (!keep) {
		await args.sdk.session.clear();
		throw new Error(DIFFERENT_PROFILE_MESSAGE);
	}

	clearSanctumIdentitySdk(pubkey, args.sdk);
	await args.tokens.persist(pubkey, args.sdk);
	adoptSanctumIdentitySdk(pubkey, args.sdk);

	if (args.purpose.kind === "reauth" && !expected) {
		return { status: "different-profile", pubkey, adopted: true };
	}
	return { status: "ready", pubkey, adopted: true };
}

/** Stores these tokens under the pubkey Sanctum returns, then closes the client. */
export async function storeSignInSession(tokens: TokensData): Promise<string> {
	const holder = createTokenAdapter(tokens);
	const sdk = createSanctumDK({
		url: SANCTUM_URL,
		tokenDataAdapter: holder.adapter,
	});
	try {
		const pubkey = await sdk.api.getPublicKey();
		if (!holder.latest()) {
			throw new Error(SESSION_CLEARED_MESSAGE);
		}
		clearSanctumIdentitySdk(pubkey, sdk);
		await holder.persist(pubkey, sdk);
		return pubkey;
	} finally {
		await sdk.destroy();
	}
}
