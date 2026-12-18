import { bytesToHex } from "@noble/hashes/utils";
import { generateSecretKey, getPublicKey } from "nostr-tools";
import { describe, expect, it } from "vitest";
import type { SourceToMigrate } from "./types";
import { migrateToDocs } from "./migrateToDocs";

function keyPair() {
	const secret = generateSecretKey();
	const privateKey = bytesToHex(secret);
	const publicKey = getPublicKey(secret);
	return { privateKey, publicKey };
}

const lightningPub = keyPair();
const sourceKeys = keyPair();
const relays = ["wss://relay.shock.network/"];
const id = `${lightningPub.publicKey}-${sourceKeys.publicKey}`;

function source(slice: "payTo" | "spendFrom", extra: Partial<SourceToMigrate> = {}): SourceToMigrate {
	return {
		slice,
		id,
		lpk: lightningPub.publicKey,
		relays,
		keys: sourceKeys,
		...extra,
	};
}

describe("migrateToDocs", () => {
	it("pairs a pay source and a spend source into one doc", () => {
		const [doc] = migrateToDocs([
			source("spendFrom", { label: "spend label", adminToken: "token" }),
			source("payTo", {
				label: "pay label",
				vanityName: "node",
				bridgeUrl: "https://bridge.shock.network",
				isNdebitDiscoverable: true,
			}),
		]);

		expect(doc.source_id).toBe(id);
		expect(doc.lpk).toBe(lightningPub.publicKey);
		expect(doc.keys).toEqual(sourceKeys);
		expect(doc.label.value).toBe("pay label");
		expect(doc.admin_token.value).toBe("token");
		expect(doc.is_ndebit_discoverable.value).toBe(true);
		expect(doc.bridgeUrl.value).toBe("https://bridge.shock.network/");
		expect(doc.vanity_name).toBe("node");
		expect(doc.relays["wss://relay.shock.network/"]?.present).toBe(true);
		expect(doc.relays["not-a-relay"]).toBeUndefined();
		expect(doc.deleted.value).toBe(false);
	});

	it("keeps a spend-only source and leaves pay fields empty", () => {
		const [doc] = migrateToDocs([
			source("spendFrom", { label: "spend label", adminToken: "token" }),
		]);

		expect(doc.label.value).toBe("spend label");
		expect(doc.admin_token.value).toBe("token");
		expect(doc.is_ndebit_discoverable.value).toBe(false);
		expect(doc.bridgeUrl.value).toBeNull();
		expect(doc.vanity_name).toBeUndefined();
	});

	it("keeps the pay relay list when spend has a different one", () => {
		const [doc] = migrateToDocs([
			source("spendFrom", { relays: ["wss://spend.shock.network/"] }),
			source("payTo", { relays: ["wss://pay.shock.network/"] }),
		]);

		expect(doc.relays["wss://pay.shock.network/"]?.present).toBe(true);
		expect(doc.relays["wss://spend.shock.network/"]).toBeUndefined();
	});
});
