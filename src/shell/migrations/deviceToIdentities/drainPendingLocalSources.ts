import { decodeNprofile } from "@/constants";
import { WsUrlSchema } from "@/lib/urlZod";
import { sourcesActions, docsSelectors } from "@/State/scoped/backups/sources/slice";
import { selectActiveIdentityRuntime } from "@/State/identitiesRegistry/slice";
import {
	persistor,
	type AppThunk,
	type AppThunkDispatch,
	type RootState,
} from "@/State/store/store";
import { migrateToDocs } from "./legacySources/migrateToDocs";
import type { SourceToMigrate } from "./legacySources/types";
import {
	clearPendingLocalSourcesJournal,
	readPendingLocalSourcesJournal,
	type PendingLocalSource,
} from "./pendingLocalSourcesJournal";

/**
 * Apply journaled local sources after an identity is unlocked.
 * Clears the journal only after that absorb.
 */
export const drainPendingDeviceToIdentitiesLocalSources = (): AppThunk<
	Promise<void>
> => async (dispatch, getState) => {
	const pending = await readPendingLocalSourcesJournal();
	if (pending.length === 0) {
		return;
	}

	if (!selectActiveIdentityRuntime(getState())) {
		return;
	}

	applyLocalLegacySourcesIfMissing(dispatch, getState, pending.map(toSource));
	await clearPendingLocalSourcesJournal();
	await persistor.flush().catch(() => { });
};

function toSource(entry: PendingLocalSource): SourceToMigrate {
	const profile = decodeNprofile(entry.pasteField);
	const relays: string[] = [];
	for (const relay of profile.relays ?? []) {
		const parsed = WsUrlSchema.safeParse(relay);
		if (parsed.success) relays.push(parsed.data);
	}

	const source: SourceToMigrate = {
		slice: entry.slice,
		id: entry.id,
		lpk: profile.pubkey,
		relays,
		keys: entry.keys,
	};

	if (entry.label !== undefined) source.label = entry.label;
	if (entry.slice === "payTo") {
		if (entry.vanityName !== undefined) source.vanityName = entry.vanityName;
		if (entry.bridgeUrl !== undefined) source.bridgeUrl = entry.bridgeUrl;
		if (entry.isNdebitDiscoverable !== undefined) {
			source.isNdebitDiscoverable = entry.isNdebitDiscoverable;
		}
	} else if (entry.adminToken !== undefined) {
		source.adminToken = entry.adminToken;
	}

	return source;
}

function applyLocalLegacySourcesIfMissing(
	dispatch: AppThunkDispatch,
	getState: () => RootState,
	localSources: SourceToMigrate[],
): void {
	if (!localSources.length) {
		return;
	}

	const existingSourceIds = new Set(docsSelectors.selectIds(getState()));
	const docs = migrateToDocs(localSources).filter(
		(doc) => !existingSourceIds.has(doc.source_id),
	);

	for (const sourceDoc of docs) {
		const { vanity_name, ...source } = sourceDoc;
		dispatch(sourcesActions._createDraftDoc({
			sourceId: source.source_id,
			draft: source,
		}));
		if (vanity_name) {
			dispatch(sourcesActions.setVanityName({
				sourceId: source.source_id,
				vanityName: vanity_name,
			}));
		}
	}
}
