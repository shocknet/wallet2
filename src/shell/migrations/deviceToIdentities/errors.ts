export type DeviceToIdentitiesMigrationFailure = {
	migration: "device-to-identities-migration";
	title: string;
	message: string;
	detail?: string;
};

export type DeviceToIdentitiesRepairAction = "retry" | "continue-with-local-sources";

export type LegacyBackupKind =
	| "none"
	| "sanctum"
	| "extension"
	| "corrupt"
	| "unknown";

export class DeviceToIdentitiesMigrationError extends Error {
	readonly name = "DeviceToIdentitiesMigrationError";

	constructor(
		readonly title: string,
		message: string,
		readonly detail?: string,
	) {
		super(message);
	}
}

export function toDeviceToIdentitiesMigrationFailure(
	error: DeviceToIdentitiesMigrationError,
): DeviceToIdentitiesMigrationFailure {
	return {
		migration: "device-to-identities-migration",
		title: error.title,
		message: error.message,
		detail: error.detail,
	};
}
