import type { SanctumDK, TokensData } from "sanctum-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	clearSanctumIdentitySdk,
	getSanctumIdentitySdk,
} from "./sanctumIdentitySdkManager";
import {
	createPubkeyTokenAdapter,
	createTokenAdapter,
	DIFFERENT_PROFILE_MESSAGE,
	installSignInSession,
	type SignInTokens,
} from "./sanctumSignIn";
import { readSanctumTokens, writeSanctumTokens } from "./sanctumTokensStore";

const { mem } = vi.hoisted(() => ({ mem: new Map<string, string>() }));

vi.mock("@capacitor/core", () => ({
	Capacitor: {
		isNativePlatform: () => false,
		getPlatform: () => "web",
	},
}));

vi.mock("@/storage/redux-persist-ionic-storage-adapter", () => ({
	default: {
		getItem: async (key: string) => mem.get(key) ?? null,
		setItem: async (key: string, value: string) => {
			mem.set(key, value);
		},
		removeItem: async (key: string) => {
			mem.delete(key);
		},
	},
}));

function tokens(refresh: string, expiresAt = 10_000): TokensData {
	return {
		access_token: `access-${refresh}`,
		account_identifier: "account",
		expires_at: expiresAt,
		identifier: "grant-1",
		refresh_expires_at: expiresAt + 10_000,
		refresh_token: refresh,
	};
}

function fakeSdk(pubkey: string, holder: SignInTokens, onClear?: () => Promise<void>): SanctumDK {
	return {
		api: { getPublicKey: async () => pubkey },
		session: {
			setTokenData: async (tokens: TokensData) => {
				await holder.adapter.setTokenData(tokens);
			},
			clear: onClear ?? (async () => {
				await holder.adapter.clearTokenData();
			}),
		},
		destroy: async () => undefined,
	} as SanctumDK;
}

const alice = "a".repeat(64);
const bob = "b".repeat(64);

beforeEach(() => {
	mem.clear();
	clearSanctumIdentitySdk(alice);
	clearSanctumIdentitySdk(bob);
});

describe("installSignInSession", () => {
	it("stores a create sign-in under the discovered pubkey and adopts that client", async () => {
		const holder = createTokenAdapter(tokens("r-new"));
		const sdk = fakeSdk(alice, holder);

		const result = await installSignInSession({
			sdk,
			tokens: holder,
			purpose: { kind: "create" },
			isKnownProfile: () => true,
		});

		expect(result).toEqual({ status: "ready", pubkey: alice, adopted: true });
		expect(holder.adapter.lockScope).toBe(alice);
		expect(await readSanctumTokens(alice)).toMatchObject({ refresh_token: "r-new" });
		expect(getSanctumIdentitySdk(alice)).toBe(sdk);
	});

	it("keeps an existing profile's new refresh token when reauth signs into that other profile", async () => {
		await writeSanctumTokens(bob, tokens("r-old"));
		const holder = createTokenAdapter(tokens("r-new"));
		const cleared = vi.fn(async () => undefined);
		const sdk = fakeSdk(bob, holder, cleared);

		const result = await installSignInSession({
			sdk,
			tokens: holder,
			purpose: { kind: "reauth", profilePubkey: alice },
			isKnownProfile: (pubkey) => pubkey === bob,
		});

		expect(result).toEqual({ status: "different-profile", pubkey: bob, adopted: true });
		expect(holder.adapter.lockScope).toBe(bob);
		expect(cleared).not.toHaveBeenCalled();
		expect(await readSanctumTokens(bob)).toMatchObject({ refresh_token: "r-new" });
		expect(await readSanctumTokens(alice)).toBeNull();
		expect(getSanctumIdentitySdk(bob)).toBe(sdk);
	});

	it("drops a reauth sign-in for a pubkey this wallet does not store", async () => {
		const holder = createTokenAdapter(tokens("r-new"));
		let memory: TokensData | null = tokens("r-new");
		const cleared = vi.fn(async () => {
			memory = null;
			await holder.adapter.clearTokenData();
		});
		const sdk = fakeSdk(bob, holder, cleared);

		await expect(installSignInSession({
			sdk,
			tokens: holder,
			purpose: { kind: "reauth", profilePubkey: alice },
			isKnownProfile: () => false,
		})).rejects.toThrow(DIFFERENT_PROFILE_MESSAGE);

		expect(cleared).toHaveBeenCalledOnce();
		expect(memory).toBeNull();
		expect(holder.adapter.lockScope).not.toBe(bob);
		expect(await readSanctumTokens(bob)).toBeNull();
		expect(getSanctumIdentitySdk(bob)).toBeNull();
	});

	it("stores a matching reauth on the expected profile", async () => {
		const holder = createTokenAdapter(tokens("r-new"));
		const sdk = fakeSdk(alice, holder);

		const result = await installSignInSession({
			sdk,
			tokens: holder,
			purpose: { kind: "reauth", profilePubkey: alice },
			isKnownProfile: () => false,
		});

		expect(result.status).toBe("ready");
		expect(holder.adapter.lockScope).toBe(alice);
		expect(await readSanctumTokens(alice)).toMatchObject({ refresh_token: "r-new" });
		expect(getSanctumIdentitySdk(alice)).toBe(sdk);
	});
});

describe("pubkey token adapter", () => {
	it("uses the pubkey as the lock scope", () => {
		expect(createPubkeyTokenAdapter(alice).lockScope).toBe(alice);
	});

	it("writes the tokens it is given", async () => {
		const adapter = createPubkeyTokenAdapter(alice);
		await writeSanctumTokens(alice, tokens("r1"));

		await adapter.setTokenData(tokens("r2", 20_000));

		expect(await readSanctumTokens(alice)).toMatchObject({ refresh_token: "r2" });
	});
});
