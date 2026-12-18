export type BeaconEnrollState = "open" | "invite_only" | "closed";

export function parseBeaconEnrollState(raw: unknown): BeaconEnrollState | undefined {
	return raw === "open" || raw === "invite_only" || raw === "closed" ? raw : undefined;
}

export function getEnrollBlockReason(
	enrollState: BeaconEnrollState | undefined,
	opts: { hasInvite?: boolean } = {},
): string | null {
	if (enrollState === "closed") {
		return opts.hasInvite
			? "This Pub is not accepting new accounts, including invitations."
			: "This Pub is not accepting new accounts.";
	}
	if (enrollState === "invite_only" && !opts.hasInvite) {
		return "This Pub requires an invitation to create a new account.";
	}
	return null;
}
