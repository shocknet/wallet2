import { getBootstrapMigrationTarget, isDeprecatedBootstrapKey } from "@/lib/bootstrapRotation";
import type { SourceDocV0 } from "./schema";
import type { SourcesState } from "./state";

export function rotateBootstrapSource(doc: SourceDocV0): SourceDocV0 {
	const target = getBootstrapMigrationTarget(doc.lpk);
	if (!target) return doc;

	// The source ID addresses its history, favorites and backup document.
	// Keep it stable as the transport destination changes.
	const relays = Object.fromEntries(target.relays.map(relay => [
		relay,
		{ present: true, clock: { v: 0, by: doc.keys.publicKey } },
	]));
	return { ...doc, lpk: target.pubkey, relays };
}

export function migratePersistedBootstrapSources(state: SourcesState) {
	for (const id of state.docs.ids) {
		const source = state.docs.entities[id];
		if (!source) continue;

		source.draft = rotateBootstrapSource(source.draft);
		if (source.base) source.base = rotateBootstrapSource(source.base);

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
