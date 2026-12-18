import { deleteIdentityScopedPersist } from "@/State/identitiesRegistry/helpers/deleteIdentityStorage";
import type { AppThunk } from "@/State/store/store";
import {
	SecureIdentitiesMigrationError,
	toSecureIdentitiesMigrationFailure,
	type SecureIdentitiesMigrationFailure,
} from "./errors";
import { deleteMigrationJournal } from "./migration/journal";
import { migratePendingIdentity } from "./migration/migrateIdentity";
import { removePendingV0Identity } from "./resume/pendingBag";
import { quarantineInsecureIdentities } from "./resume/quarantine";

export type SecureIdentitiesMigrationResult =
	| { ok: true }
	| { ok: false; failure: SecureIdentitiesMigrationFailure };

/**
 * Move every version-0 identity into the bag, then migrate one at a time.
 * The first identity that fails stops the pass. Identities that already
 * finished stay flushed, and the next run continues with what is left.
 */
export const runSecureIdentitiesMigration = (): AppThunk<
	Promise<SecureIdentitiesMigrationResult>
> => async (dispatch, getState) => {
	try {
		const pending = await quarantineInsecureIdentities(dispatch, getState);
		if (pending.length === 0) {
			return { ok: true };
		}

		for (const identity of pending) {
			try {
				await migratePendingIdentity(identity, dispatch);
			} catch (error) {
				return {
					ok: false,
					failure: toSecureIdentitiesMigrationFailure(error, identity.pubkey),
				};
			}
		}

		return { ok: true };
	} catch (error) {
		return {
			ok: false,
			failure: toSecureIdentitiesMigrationFailure(error),
		};
	}
};

/**
 * Remove the failing profile from the bag and delete its stored slices.
 * The registry no longer has this pubkey. Quarantine removed it.
 */
export async function continueFreshAfterSecureIdentitiesFailure(
	failure: SecureIdentitiesMigrationFailure,
): Promise<void> {
	if (!failure.pubkey) {
		throw new SecureIdentitiesMigrationError(
			"Identity upgrade failed",
			"Cannot continue without the profile that failed.",
			"",
			["retry"],
		);
	}

	await deleteIdentityScopedPersist(failure.pubkey);
	await deleteMigrationJournal(failure.pubkey);
	await removePendingV0Identity(failure.pubkey);
}
