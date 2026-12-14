import { appTag, getNip78Event } from "@/Api/nostrHandler";
import { NOSTR_PRIVATE_KEY_STORAGE_KEY } from "@/constants";
import { HexKeySchema } from "@/lib/regex";
import type { IdentityNostrApi } from "@/State/identitiesRegistry/helpers/identityNostrApi";
import { isRecord, parseJson } from "./legacyJson";
import { extractLegacySources, normalizeLegacySource } from "./legacyMigration";
import type { SourceToMigrate } from "./types";

/**
 * Reads a legacy remote backup through the identity nostr api.
 * A relay or network failure is left to throw. No event is an empty source list.
 */

type LegacySlice = "payTo" | "spendFrom";

async function readDecryptedBackup(
	api: IdentityNostrApi,
	dTag: string,
): Promise<string | undefined> {
	const pubkey = await api.getPublicKey();
	const relays = Object.keys(await api.getRelays());
	const event = await getNip78Event(pubkey, relays, dTag);
	if (!event?.content) return undefined;
	const decrypted = await api.decrypt(pubkey, event.content);
	return decrypted || undefined;
}

function sourcesFromSliceState(
	slice: LegacySlice,
	state: unknown,
	devicePrivateKey: string | undefined,
): SourceToMigrate[] {
	const sources: SourceToMigrate[] = [];
	for (const entry of extractLegacySources(state)) {
		const normalized = normalizeLegacySource(slice, entry, devicePrivateKey);
		if (normalized) sources.push(normalized);
	}
	return sources;
}

function deviceKeyFromDocument(
	data: Record<string, unknown>,
	devicePrivateKey: string | undefined,
): string | undefined {
	const parsed = HexKeySchema.safeParse(data[NOSTR_PRIVATE_KEY_STORAGE_KEY]);
	return parsed.success ? parsed.data : devicePrivateKey;
}

function sourcesFromEmbeddedDocument(
	data: Record<string, unknown>,
	devicePrivateKey: string | undefined,
): SourceToMigrate[] {
	const key = deviceKeyFromDocument(data, devicePrivateKey);
	const sources: SourceToMigrate[] = [];
	for (const slice of ["payTo", "spendFrom"] as const) {
		const raw = data[slice];
		const state = typeof raw === "string" ? parseJson(raw) : raw;
		if (state === undefined) continue;
		sources.push(...sourcesFromSliceState(slice, state, key));
	}
	return sources;
}

function sliceForShardKind(kind: unknown): LegacySlice | undefined {
	if (kind === "paySource") return "payTo";
	if (kind === "spendSource") return "spendFrom";
	return undefined;
}

function isSourceShardTag(tag: string): boolean {
	const normalized = tag.toLowerCase();
	return normalized.includes("paysource") || normalized.includes("spendsource");
}

async function sourcesFromShards(
	api: IdentityNostrApi,
	dtags: unknown[],
	devicePrivateKey: string | undefined,
): Promise<SourceToMigrate[]> {
	const sources: SourceToMigrate[] = [];

	for (const tag of dtags) {
		if (typeof tag !== "string" || !isSourceShardTag(tag)) continue;

		const decrypted = await readDecryptedBackup(api, tag);
		if (!decrypted) continue;

		const shard = parseJson(decrypted);
		if (!isRecord(shard)) continue;

		const slice = sliceForShardKind(shard.kind);
		if (!slice) continue;

		const normalized = normalizeLegacySource(slice, shard.source, devicePrivateKey);
		if (normalized) sources.push(normalized);
	}

	return sources;
}

export function legacySourcesFromBackupDocument(
	data: unknown,
	devicePrivateKey: string | undefined,
): SourceToMigrate[] {
	if (!isRecord(data)) return [];
	return sourcesFromEmbeddedDocument(data, devicePrivateKey);
}

export async function fetchLegacyRemoteSources(
	api: IdentityNostrApi,
	devicePrivateKey: string | undefined,
): Promise<SourceToMigrate[]> {
	const decrypted = await readDecryptedBackup(api, appTag);
	if (!decrypted) return [];

	const root = parseJson(decrypted);
	if (!isRecord(root)) return [];

	if (Array.isArray(root.dtags)) {
		return sourcesFromShards(api, root.dtags, devicePrivateKey);
	}

	return sourcesFromEmbeddedDocument(root, devicePrivateKey);
}
