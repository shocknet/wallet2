import { getDeviceId } from "@/constants";
import { BridgeUrlSchema, SourceType, type SourceDocV0 } from "@/State/scoped/backups/sources/schema";
import { newflag, newLww, type LwwFlag } from "@/State/sync/lww";
import type { SourceToMigrate } from "./types";

export type LegacySourceDoc = SourceDocV0 & { vanity_name?: string };

function relayFlags(relays: string[], by: string): Record<string, LwwFlag> {
	const flags: Record<string, LwwFlag> = {};
	for (const relay of relays) {
		flags[relay] = newflag(true, by);
	}
	return flags;
}

export function migrateToDocs(sources: SourceToMigrate[]): LegacySourceDoc[] {
	const by = getDeviceId();
	const byId = new Map<string, { payTo?: SourceToMigrate; spendFrom?: SourceToMigrate }>();

	for (const source of sources) {
		const bucket = byId.get(source.id) ?? {};
		if (source.slice === "spendFrom") {
			bucket.spendFrom = source;
		} else {
			bucket.payTo = source;
		}
		byId.set(source.id, bucket);
	}

	const docs: LegacySourceDoc[] = [];
	for (const [id, { payTo, spendFrom }] of byId) {
		const relays = payTo?.relays ?? spendFrom?.relays;
		const keys = payTo?.keys ?? spendFrom?.keys;
		const lpk = payTo?.lpk ?? spendFrom?.lpk;
		if (!relays || !keys || !lpk) continue;

		const bridge = BridgeUrlSchema.safeParse(payTo?.bridgeUrl ?? null);
		const vanityName = payTo?.vanityName;
		const doc: LegacySourceDoc = {
			doc_type: "doc/shockwallet/source_",
			schema_rev: 0,
			source_id: id,
			label: newLww(payTo?.label ?? spendFrom?.label ?? null, by),
			deleted: newLww(false, by),
			created_at: Date.now(),
			type: SourceType.NPROFILE_SOURCE,
			lpk,
			keys,
			is_ndebit_discoverable: newLww(!!payTo?.isNdebitDiscoverable, by),
			admin_token: newLww(spendFrom?.adminToken ?? null, by),
			relays: relayFlags(relays, by),
			bridgeUrl: newLww(bridge.success ? bridge.data : null, by),
		};
		if (vanityName) doc.vanity_name = vanityName;
		docs.push(doc);
	}

	return docs;
}
