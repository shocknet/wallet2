export {
	legacyBackupSelectsSanctumOrExtension,
	runDeviceToIdentitiesMigration,
} from "./migration";

export { DeviceToIdentitiesMigrationError } from "./errors";
export type {
	DeviceToIdentitiesMigrationFailure,
	DeviceToIdentitiesRepairAction,
} from "./errors";

export { deviceToIdentitiesRepairLabel } from "./failures";

export {
	clearLegacyBackupState,
	clearLegacyDeviceStorage,
} from "./cleanupLegacyDeviceStorage";

export { drainPendingDeviceToIdentitiesLocalSources } from "./drainPendingLocalSources";

export {
	SanctumLegacyUpgradeRefusedError,
	upgradeLegacySanctumAccessToken,
} from "./sanctumUpgrade";

export {
	fetchLegacyRemoteSources,
	legacySourcesFromBackupDocument,
} from "./legacySources/legacyBackups";
export { migrateToDocs } from "./legacySources/migrateToDocs";
export type { SourceToMigrate } from "./legacySources/types";
