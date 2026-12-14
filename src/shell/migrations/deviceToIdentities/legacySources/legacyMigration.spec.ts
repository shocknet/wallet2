import { bytesToHex } from "@noble/hashes/utils";
import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { describe, expect, it } from "vitest";
import { extractLegacySources, normalizeLegacySource } from "./legacyMigration";
import { WsUrlSchema } from "@/lib/urlZod";

function keyPair() {
	const secret = generateSecretKey();
	const privateKey = bytesToHex(secret);
	const publicKey = getPublicKey(secret);
	return { privateKey, publicKey };
}

const relayUrl = "wss://relay.shock.network";

const lightningPub = keyPair();
const sourceKeys = keyPair();
const deviceKeys = keyPair();
const pasteField = nip19.nprofileEncode({
	pubkey: lightningPub.publicKey,
	relays: [relayUrl],
});

const arraySource = {
	pasteField,
	label: "Bootstrap Node",
};
const keyedSource = {
	...arraySource,
	pubSource: true,
	id: lightningPub.publicKey,
	keys: sourceKeys,
};
const rekeyedSource = {
	...keyedSource,
	id: `${lightningPub.publicKey}-${sourceKeys.publicKey}`,
};

describe("extractLegacySources", () => {
	it("reads the array stored before sources became a record", () => {
		const lnurl = { pasteField: "lnurl1example", id: "lnurl1example" };

		expect(extractLegacySources([arraySource, lnurl, null])).toEqual([arraySource, lnurl]);
	});

	it("reads a sources record and ignores order", () => {
		const record = {
			sources: {
				[lightningPub.publicKey]: keyedSource,
				"lnurl1example": { pasteField: "lnurl1example", id: "lnurl1example" },
			},
		};

		expect(extractLegacySources(record)).toEqual(Object.values(record.sources));
	});


	it("unwraps the versioned storage value and returns its data", () => {
		expect(extractLegacySources({
			version: 3,
			data: [arraySource],
		})).toEqual([arraySource]);

		expect(extractLegacySources({
			version: 5,
			data: { sources: { [rekeyedSource.id]: rekeyedSource }, order: [] },
		})).toEqual([rekeyedSource]);
	});

	it("returns an empty list for any other shape", () => {
		expect(extractLegacySources(null)).toEqual([]);
		expect(extractLegacySources({ order: [] })).toEqual([]);
	});
});

describe("normalizeLegacySource", () => {
	it("drops a source that is not a Lightning Pub nprofile", () => {
		expect(normalizeLegacySource("payTo", {
			pasteField: "lnurl1example",
			id: "lnurl1example",
		}, undefined)).toBeUndefined();
	});

	it("keeps a source that already has a matching key pair", () => {
		expect(normalizeLegacySource("payTo", keyedSource, undefined)).toEqual({
			slice: "payTo",
			id: `${lightningPub.publicKey}-${sourceKeys.publicKey}`,
			lpk: lightningPub.publicKey,
			relays: [WsUrlSchema.parse(relayUrl)],
			label: "Bootstrap Node",
			keys: sourceKeys,
			vanityName: undefined,
			bridgeUrl: undefined,
			isNdebitDiscoverable: undefined,
		});
	});

	it("drops a Lightning Pub source with no key pair when the device key is missing", () => {
		expect(normalizeLegacySource("payTo", arraySource, undefined)).toBeUndefined();
	});

	it("fills a missing key pair from the device private key", () => {
		expect(normalizeLegacySource("spendFrom", {
			pasteField,
			label: "Node",
			adminToken: "token",
		}, deviceKeys.privateKey)).toEqual({
			slice: "spendFrom",
			id: `${lightningPub.publicKey}-${deviceKeys.publicKey}`,
			lpk: lightningPub.publicKey,
			relays: [WsUrlSchema.parse(relayUrl)],
			label: "Node",
			keys: deviceKeys,
			adminToken: "token",
		});
	});

});
