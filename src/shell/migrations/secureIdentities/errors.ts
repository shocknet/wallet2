export type SecureIdentitiesRepairAction = "retry" | "drop";

export type SecureIdentitiesMigrationFailure = {
	migration: "secure-identities-migration";
	title: string;
	message: string;
	detail?: string;
	pubkey: string;
	repairActions: SecureIdentitiesRepairAction[];
};

export class SecureIdentitiesMigrationError extends Error {
	readonly name = "SecureIdentitiesMigrationError";

	constructor(
		readonly title: string,
		message: string,
		readonly pubkey: string,
		readonly repairActions: readonly SecureIdentitiesRepairAction[],
		options?: { detail?: string; cause?: unknown },
	) {
		super(message, options);
		this.detail = options?.detail;
	}

	readonly detail?: string;
}

export function toSecureIdentitiesMigrationFailure(
	error: unknown,
	fallbackPubkey = "",
): SecureIdentitiesMigrationFailure {
	if (error instanceof SecureIdentitiesMigrationError) {
		const pubkey = error.pubkey || fallbackPubkey;
		return {
			migration: "secure-identities-migration",
			title: error.title,
			message: error.message,
			detail: error.detail,
			pubkey,
			repairActions: repairActionsFor(pubkey, error.repairActions),
		};
	}

	const message = error instanceof Error ? error.message : String(error);

	return {
		migration: "secure-identities-migration",
		title: "Identity upgrade failed",
		message: message || "an unknown error occurred",
		pubkey: fallbackPubkey,
		repairActions: repairActionsFor(fallbackPubkey, ["retry", "drop"]),
	};
}

function repairActionsFor(
	pubkey: string,
	actions: readonly SecureIdentitiesRepairAction[],
): SecureIdentitiesRepairAction[] {
	const available = pubkey
		? [...actions]
		: actions.filter((action) => action !== "drop");
	return available.length > 0 ? available : ["retry"];
}
