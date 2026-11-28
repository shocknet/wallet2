import { getBootstrapMigrationTarget, isDeprecatedBootstrapKey } from "@/lib/bootstrapRotation";
import type { SourceDocV0 } from "./schema";
import type { SourcesState } from "./state";
import { WsUrlSchema } from "@/lib/urlZod";
import { newflag } from "@/State/sync/lww";
import { getDeviceId } from "@/constants";

function mergeRotatedRelayFlag(doc: SourceDocV0, relay: string) {
	const existing = doc.relays[WsUrlSchema.parse(relay)];
	if (existing?.present) return existing;
	return newflag(true, getDeviceId());
}

export function rotateBootstrapSource(doc: SourceDocV0): SourceDocV0 {
	if (doc.deleted.value) return doc;
	const target = getBootstrapMigrationTarget(doc.lpk);
	if (!target) return doc;

	// The source ID addresses its history, favorites and backup document.
	// Keep it stable as the transport destination changes.
	const relays = Object.fromEntries(target.relays.map(relay => [
		relay,
		mergeRotatedRelayFlag(doc, relay),
	]));
	return { ...doc, lpk: target.pubkey, relays };
}

export function migratePersistedBootstrapSources(state: SourcesState) {
	for (const id of state.docs.ids) {
		const source = state.docs.entities[id];
		if (!source) continue;

		const prevDraftLpk = source.draft.lpk;
		const prevBaseLpk = source.base?.lpk;
		source.draft = rotateBootstrapSource(source.draft);
		if (source.base) source.base = rotateBootstrapSource(source.base);

		const rotated = source.draft.lpk !== prevDraftLpk || (!!source.base && source.base.lpk !== prevBaseLpk);
		if (rotated && !source.draft.deleted.value) {
			source.dirty = true;
			source.pendingBootstrapSync = true;
		}

		const metadata = state.metadata.entities[id];
		if (!metadata) continue;
		const metadataDeprecated = isDeprecatedBootstrapKey(metadata.lpk);
		if (metadataDeprecated || isDeprecatedBootstrapKey(source.draft.lpk)) {
			if (getBootstrapMigrationTarget(metadata.lpk)) {
				metadata.lpk = source.draft.lpk;
			}
			delete metadata.noffer;
			delete metadata.ndebit;
			delete metadata.nmanage;
		}
	}
	return state;
}
