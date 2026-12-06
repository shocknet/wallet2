import { identitiesRegistryActions } from "@/State/identitiesRegistry/slice";
import { isSecureIdentity } from "@/State/identitiesRegistry/types";
import { persistor, type AppThunkDispatch, type RootState } from "@/State/store/store";
import { deleteMigrationJournalsAbsentFromBag } from "../migration/journal";
import type { IdentityV0 } from "../identityV0";
import {
	PendingV0BagUnreadableError,
	pendingV0BagSchema,
	readPendingV0Bag,
	writePendingV0Bag,
} from "./pendingBag";

/**
 * Copy every version-0 identity into the bag, then remove it from the registry.
 * The bag write finishes before the registry changes, so a crash keeps a copy.
 * A bag entry whose pubkey is already secure was migrated on a previous boot.
 * It is dropped, and it is not returned. Journals absent from the bag about
 * to be written are deleted with that write. A failed check writes nothing.
 */
export async function quarantineInsecureIdentities(
	dispatch: AppThunkDispatch,
	getState: () => RootState,
): Promise<IdentityV0[]> {
	const state = getState();
	const byPubkey = new Map<string, IdentityV0>();
	for (const identity of await readPendingV0Bag()) {
		const existing = state.identitiesRegistry.entities[identity.pubkey];
		if (existing && isSecureIdentity(existing)) {
			continue;
		}
		byPubkey.set(identity.pubkey, identity);
	}

	const insecurePubkeys: string[] = [];
	for (const entity of Object.values(state.identitiesRegistry.entities)) {
		if (!entity || isSecureIdentity(entity)) {
			continue;
		}

		const v0 = entity as unknown as IdentityV0;
		byPubkey.set(v0.pubkey, v0);
		insecurePubkeys.push(v0.pubkey);
	}

	const parsed = pendingV0BagSchema.safeParse([...byPubkey.values()]);
	if (!parsed.success) {
		throw new PendingV0BagUnreadableError();
	}

	const pending: IdentityV0[] = parsed.data;
	await deleteMigrationJournalsAbsentFromBag(new Set(pending.map((identity) => identity.pubkey)));
	await writePendingV0Bag(pending);

	for (const pubkey of insecurePubkeys) {
		if (state.identitiesRegistry.lastActiveIdentityId === pubkey) {
			dispatch(identitiesRegistryActions.clearLastActiveIdentityId());
		}
		dispatch(identitiesRegistryActions.removeIdentity({ pubkey }));
	}

	await persistor.flush();
	return pending;
}
