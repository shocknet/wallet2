import { describe, expect, it } from "vitest";
import { getEnrollBlockReason, parseBeaconEnrollState } from "./enrollGate";

describe("parseBeaconEnrollState", () => {
	it("accepts open, invite_only, and closed", () => {
		expect(parseBeaconEnrollState("open")).toBe("open");
		expect(parseBeaconEnrollState("invite_only")).toBe("invite_only");
		expect(parseBeaconEnrollState("closed")).toBe("closed");
	});

	it("returns undefined for absent or unrecognized values", () => {
		expect(parseBeaconEnrollState(undefined)).toBeUndefined();
		expect(parseBeaconEnrollState(null)).toBeUndefined();
		expect(parseBeaconEnrollState("bogus")).toBeUndefined();
		expect(parseBeaconEnrollState(123)).toBeUndefined();
	});
});

describe("getEnrollBlockReason", () => {
	it("allows open and unknown states", () => {
		expect(getEnrollBlockReason("open")).toBeNull();
		expect(getEnrollBlockReason(undefined)).toBeNull();
		expect(getEnrollBlockReason("open", { hasInvite: true })).toBeNull();
		expect(getEnrollBlockReason(undefined, { hasInvite: true })).toBeNull();
	});

	it("blocks closed for both direct add and invites", () => {
		expect(getEnrollBlockReason("closed")).toBe("This Pub is not accepting new accounts.");
		expect(getEnrollBlockReason("closed", { hasInvite: true })).toBe(
			"This Pub is not accepting new accounts, including invitations.",
		);
	});

	it("blocks invite_only only when no invite token is present", () => {
		expect(getEnrollBlockReason("invite_only")).toBe(
			"This Pub requires an invitation to create a new account.",
		);
		expect(getEnrollBlockReason("invite_only", { hasInvite: true })).toBeNull();
	});
});
