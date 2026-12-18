export {
	continueFreshAfterSecureIdentitiesFailure,
	runSecureIdentitiesMigration,
} from "./migration";
export type { SecureIdentitiesMigrationResult } from "./migration";

export {
	SecureIdentitiesMigrationError,
	toSecureIdentitiesMigrationFailure,
} from "./errors";
export type {
	SecureIdentitiesMigrationFailure,
	SecureIdentitiesRepairAction,
} from "./errors";

export { secureIdentitiesRepairLabel } from "./failures";

export type {
	IdentityExtensionV0,
	IdentityKeysV0,
	IdentitySanctumV0,
	IdentityV0,
} from "./identityV0";
