import { appTag, getNip78Event } from "@/Api/nostrHandler";
import type { IdentityNostrApi } from "@/State/identitiesRegistry/helpers/identityNostrApi";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import { generateSecretKey, getPublicKey, nip44, type Event } from "nostr-tools";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchLegacyRemoteSources } from "./legacyBackups";
import { extractLegacySources, normalizeLegacySource } from "./legacyMigration";
import type { SourceToMigrate } from "./types";

vi.mock("@/Api/nostrHandler", () => ({
	appTag: "shockwallet",
	getNip78Event: vi.fn(),
}));

vi.mock("./legacyMigration", () => ({
	extractLegacySources: vi.fn(() => []),
	normalizeLegacySource: vi.fn(() => undefined),
}));

const mocks = {
	getNip78Event: vi.mocked(getNip78Event),
	extractLegacySources: vi.mocked(extractLegacySources),
	normalizeLegacySource: vi.mocked(normalizeLegacySource),
};

const secret = generateSecretKey();
const keys = {
	privateKey: bytesToHex(secret),
	publicKey: getPublicKey(secret),
};
const relays = ["wss://relay.example"];
const api: IdentityNostrApi = {
	getPublicKey: async () => keys.publicKey,
	getRelays: async () => ({ [relays[0]]: { read: true, write: true } }),
	decrypt: async (_pubkey, ciphertext) => {
		const conversationKey = nip44.getConversationKey(hexToBytes(keys.privateKey), keys.publicKey);
		return nip44.decrypt(ciphertext, conversationKey);
	},
	encrypt: async () => { throw new Error("unused"); },
	signEvent: async () => { throw new Error("unused"); },
};
const pay = { slice: "payTo", id: "pay" } as SourceToMigrate;
const spend = { slice: "spendFrom", id: "spend" } as SourceToMigrate;

function seal(plaintext: string): string {
	const conversationKey = nip44.getConversationKey(hexToBytes(keys.privateKey), keys.publicKey);
	return nip44.encrypt(plaintext, conversationKey);
}

function store(events: Record<string, unknown>) {
	const byTag = new Map(Object.entries(events).map(([tag, value]) => [tag, seal(JSON.stringify(value))]));
	mocks.getNip78Event.mockImplementation(async (_pubkey, _relays, dTag = appTag) => {
		const content = byTag.get(dTag);
		return content ? ({ content } as Event) : null;
	});
}

beforeEach(() => {
	mocks.getNip78Event.mockReset();
	mocks.extractLegacySources.mockReset();
	mocks.extractLegacySources.mockReturnValue([]);
	mocks.normalizeLegacySource.mockReset();
	mocks.normalizeLegacySource.mockImplementation((slice: "payTo" | "spendFrom") =>
		slice === "payTo" ? pay : spend,
	);
});

describe("fetchLegacyRemoteSources", () => {
	it("reads pay and spend shards and skips other tags", async () => {
		const paySource = { name: "pay" };
		const spendSource = { name: "spend" };
		const payTag = "shockwallet:paySource:a";
		const spendTag = "shockwallet:spendSource:b:device-1";

		store({
			[appTag]: {
				dtags: [payTag, "shockwallet:prefs", spendTag],
			},
			[payTag]: { kind: "paySource", order: 0, source: paySource },
			[spendTag]: { kind: "spendSource", order: 1, source: spendSource },
		});

		await expect(fetchLegacyRemoteSources(api, undefined)).resolves.toEqual([pay, spend]);

		expect(mocks.getNip78Event.mock.calls.map((call) => call[2])).toEqual([appTag, payTag, spendTag]);
		expect(mocks.extractLegacySources).not.toHaveBeenCalled();
		expect(mocks.normalizeLegacySource).toHaveBeenNthCalledWith(1, "payTo", paySource, undefined);
		expect(mocks.normalizeLegacySource).toHaveBeenNthCalledWith(2, "spendFrom", spendSource, undefined);
	});

	it("reads an embedded document and parses slice strings", async () => {
		const payState = { version: 5, data: [{ name: "pay" }] };
		const spendState = { version: 4, data: { sources: { b: { name: "spend" } } } };
		const payEntry = { name: "pay" };
		const spendEntry = { name: "spend" };

		store({
			[appTag]: {
				BACKUP_VERSION: 2,
				payTo: JSON.stringify(payState),
				spendFrom: JSON.stringify(spendState),
			},
		});
		mocks.extractLegacySources.mockImplementation((state: unknown) => {
			const body = state as { data?: unknown };
			return Array.isArray(body.data) ? [payEntry] : [spendEntry];
		});

		await expect(fetchLegacyRemoteSources(api, undefined)).resolves.toEqual([pay, spend]);

		expect(mocks.getNip78Event).toHaveBeenCalledTimes(1);
		expect(mocks.getNip78Event).toHaveBeenCalledWith(keys.publicKey, relays, appTag);
		expect(mocks.extractLegacySources).toHaveBeenNthCalledWith(1, payState);
		expect(mocks.extractLegacySources).toHaveBeenNthCalledWith(2, spendState);
		expect(mocks.normalizeLegacySource).toHaveBeenNthCalledWith(1, "payTo", payEntry, undefined);
		expect(mocks.normalizeLegacySource).toHaveBeenNthCalledWith(2, "spendFrom", spendEntry, undefined);
	});

	it("uses the embedded document's nostr private key", async () => {
		const payEntry = { name: "pay" };
		store({
			[appTag]: {
				payTo: { sources: { a: payEntry } },
				NOSTR_PRIVATE_KEY: keys.privateKey.toUpperCase(),
			},
		});
		mocks.extractLegacySources.mockReturnValue([payEntry]);

		await fetchLegacyRemoteSources(api, "passed-key");

		expect(mocks.normalizeLegacySource).toHaveBeenCalledWith("payTo", payEntry, keys.privateKey);
	});
});
