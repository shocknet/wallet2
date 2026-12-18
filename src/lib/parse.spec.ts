import { describe, it, expect } from "vitest";
import { bytesToHex } from "@noble/hashes/utils";
import { ndebitEncode } from "@shocknet/clink-sdk";
import { generateSecretKey, nip19 } from "nostr-tools";
import { extractInviteToken, identifyBitcoinInput, parseAs, parsePrivateKey } from "@/lib/parse";
import { InputClassification } from "@/lib/types/parse";
import { satoshi } from "@/lib/units";

const REAL_INVOICE = {
	bolt11:
		"lnbc4u1p5w8ap2pp5rkd7z4csjjezjdmgtw93q5ec7es9dzzadtdu9dv5prs77tymspkqdz9tddjyar90p6z7urvv95kug3vyq3ycnj42fxzqanfvysyc6t8dp6xu6twvuh8qatzyfw46cqzzsxqrrsssp5m8qmawwx4ry79rapsdl502m3lp46syc0pqtzy0eqfxcd9m69p3uq9qxpqysgqusfw8s507ngyphyfcha26sm9yu6vwz3fqu24dmhdwh62249g9uhhuhkdkrv84y0eldzteqlpgmudgsx5gqj2lj2s2fhevexdgz2r3mgq6as625",
	amount: satoshi(400),
};

describe("identifyBitcoinInput function", () => {
	describe("LN_INVOICE", () => {
		it("LN_INVOICE: returns lowercased payload, no scheme", () => {
			const res = identifyBitcoinInput("LIGHTNING:" + REAL_INVOICE.bolt11);
			expect(res.classification).toBe(InputClassification.LN_INVOICE);
			expect(res.value).toBe(REAL_INVOICE.bolt11);
		});
		it("LN_INVOICE: takes upper case, returns lowercased payload, no scheme", () => {
			const inv = "lnbc1" + "q".repeat(10);
			const res = identifyBitcoinInput("LIGHTNING:" + inv.toUpperCase());
			expect(res.classification).toBe(InputClassification.LN_INVOICE);
			expect(res.value).toBe(inv);
		});

		it("LN_INVOICE: mixed case scheme, returns lowercased payload, no scheme", () => {
			const inv = "lnbc1" + "q".repeat(10);
			const res = identifyBitcoinInput("LIgHtNiNG:" + inv.toUpperCase());
			expect(res.classification).toBe(InputClassification.LN_INVOICE);
			expect(res.value).toBe(inv);
		});
	})


	it("LNURL: lowercased payload, no scheme", () => {
		const lnurl = "lnurl1" + "p".repeat(12);
		const res = identifyBitcoinInput("LightNing:" + lnurl);
		expect(res.classification).toBe(InputClassification.LNURL_PAY);
		expect(res.value).toBe(lnurl);
	});

	it("NOFFER: lowercased payload, no scheme", () => {
		const nof = "noffer1" + "x".repeat(16);
		const res = identifyBitcoinInput("LIGHTNING:" + nof);
		expect(res.classification).toBe(InputClassification.NOFFER);
		expect(res.value).toBe(nof);
	});

	it("NDEBIT: lowercased payload, no scheme", () => {
		const ndebit = "ndebit1" + "x".repeat(16);
		const res = identifyBitcoinInput("LIGHTNING:" + ndebit.toUpperCase());
		expect(res.classification).toBe(InputClassification.NDEBIT);
		expect(res.value).toBe(ndebit);
	});

	it("NPROFILE: lowercased nprofile with token, returned with token", () => {
		const np = "nprofile1" + "s".repeat(20);
		const token = "Admin.Token-42";
		const res = identifyBitcoinInput("NoStR:" + np + ":" + token);
		expect(res.classification).toBe(InputClassification.NPROFILE);
		expect(res.value).toBe(np + ":" + token);
	});

	it("LN_ADDRESS: preserves original casing of local-part and domain (no scheme)", () => {
		const addr = "Alice+Zap_123@example.cos";
		const res = identifyBitcoinInput("lightning:" + addr);
		expect(res.classification).toBe(InputClassification.LN_ADDRESS);
		expect(res.value).toBe(addr.toLowerCase());
	});

	it("BTC segwit: lowercased payload, no scheme", () => {
		const seg = "bc1p" + "q".repeat(12);
		const res = identifyBitcoinInput("BITCOIN:" + seg);
		expect(res.classification).toBe(InputClassification.BITCOIN_ADDRESS);
		expect(res.value).toBe(seg);
	});

	it("BTC base58: preserves original case, no scheme", () => {
		const base58 = "1BoatSLRHtKNngkdXEeobR76b53LETtpyT";
		const res = identifyBitcoinInput("Bitcoin:" + base58);
		expect(res.classification).toBe(InputClassification.BITCOIN_ADDRESS);
		expect(res.value).toBe(base58);
	});

	it("honors denylist (disallow LN_INVOICE)", () => {
		const inv = "lnbc1" + "q".repeat(10);
		const res = identifyBitcoinInput(inv, { disallowed: [InputClassification.LN_INVOICE] });
		expect(res.classification).toBe(InputClassification.UNKNOWN);
	});

	it("honors allowlist (allow only LN_INVOICE)", () => {
		const lnurl = "lnurl1" + "p".repeat(12);
		const res = identifyBitcoinInput(lnurl, { allowed: [InputClassification.LN_INVOICE] });
		expect(res.classification).toBe(InputClassification.UNKNOWN);
	});

	it("UNKNOWN for empty/whitespace", () => {
		expect(identifyBitcoinInput("   ").classification).toBe(InputClassification.UNKNOWN);
	});

	it("rejects Lightning Address with invalid domain underscore", () => {
		const res = identifyBitcoinInput("lightning:foo@exa_mple.com");
		expect(res.classification).toBe(InputClassification.UNKNOWN);
	});
});

describe("parseAs", () => {
	it("parses a lightning-prefixed invoice as LN_INVOICE", async () => {
		const parsed = await parseAs(
			"LIGHTNING:" + REAL_INVOICE.bolt11,
			InputClassification.LN_INVOICE,
			REAL_INVOICE.amount,
		);
		expect(parsed.type).toBe(InputClassification.LN_INVOICE);
		expect(parsed.data).toBe(REAL_INVOICE.bolt11);
		expect(parsed.amount).toBe(REAL_INVOICE.amount);
	});

	it("rejects a non-invoice when expecting LN_INVOICE", async () => {
		await expect(
			parseAs("lnurl1" + "p".repeat(12), InputClassification.LN_INVOICE),
		).rejects.toThrow(`Not a ${InputClassification.LN_INVOICE}`);
	});

	it("rejects amount mismatch when expectedAmount is set", async () => {
		await expect(
			parseAs(REAL_INVOICE.bolt11, InputClassification.LN_INVOICE, satoshi(1)),
		).rejects.toThrow("Amount mismatch");
	});

	it("parses a session ndebit with k1 and amount (TLV 4)", async () => {
		const k1 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
		const encoded = ndebitEncode({
			pubkey: "71b70bace4867c80be6b083d449c37486f33790df0ea4bbe6e9ce617bee34b66",
			relay: "wss://relay.example.com",
			pointer: "atm_1",
			k1,
			amount: 5000,
		});
		const parsed = await parseAs(encoded, InputClassification.NDEBIT);
		expect(parsed.type).toBe(InputClassification.NDEBIT);
		expect(parsed.ndebit.k1).toBe(k1);
		expect(parsed.ndebit.amount).toBe(5000);
	});
});

describe("parsePrivateKey", () => {
	const secret = generateSecretKey();
	const hex = bytesToHex(secret);
	const nsec = nip19.nsecEncode(secret);

	it("accepts hex, including uppercase", () => {
		expect(parsePrivateKey(hex)).toBe(hex);
		expect(parsePrivateKey(hex.toUpperCase())).toBe(hex);
		expect(parsePrivateKey(`  ${hex}  `)).toBe(hex);
	});

	it("accepts nsec and a nostr: prefix", () => {
		expect(parsePrivateKey(nsec)).toBe(hex);
		expect(parsePrivateKey(nsec.toUpperCase())).toBe(hex);
		expect(parsePrivateKey(`nostr:${nsec}`)).toBe(hex);
	});

	it("rejects other input", () => {
		expect(parsePrivateKey("")).toBeNull();
		expect(parsePrivateKey("nsec1notakey")).toBeNull();
		expect(parsePrivateKey("hello")).toBeNull();
		expect(parsePrivateKey(nip19.npubEncode(hex))).toBeNull();
	});
});

describe("NPROFILE invite vs admin token parsing", () => {
	const nprofile = nip19.nprofileEncode({
		pubkey: "a".repeat(64),
		relays: ["wss://relay.lightning.pub"],
	});

	it("parses :inv_<token> as inviteToken and leaves adminEnrollToken undefined", async () => {
		const parsed = await parseAs(`${nprofile}:inv_abc123XYZ`, InputClassification.NPROFILE);
		expect(parsed.inviteToken).toBe("abc123XYZ");
		expect(parsed.adminEnrollToken).toBeUndefined();
	});

	it("parses non-inv_ suffix as adminEnrollToken and leaves inviteToken undefined", async () => {
		const parsed = await parseAs(`${nprofile}:adminSecret42`, InputClassification.NPROFILE);
		expect(parsed.adminEnrollToken).toBe("adminSecret42");
		expect(parsed.inviteToken).toBeUndefined();
	});

	it("extractInviteToken handles full nprofile, inv_ prefix, raw token, and empty strings", () => {
		expect(extractInviteToken(`${nprofile}:inv_tok-99`)).toBe("tok-99");
		expect(extractInviteToken("inv_tok-99")).toBe("tok-99");
		expect(extractInviteToken("tok-99")).toBe("tok-99");
		expect(extractInviteToken("   ")).toBeNull();
		expect(extractInviteToken(`${nprofile}:inv_`)).toBeNull();
	});
});
