import type { NostrKeyPair } from "@/Api/nostrHandler";
import { HexKeySchema } from "@/lib/regex";
import { hexToBytes } from "@noble/hashes/utils";
import { getPublicKey, nip19 } from "nostr-tools";
import { WsUrlSchema } from "@/lib/urlZod";
import { isRecord } from "./legacyJson";
import type { SourceToMigrate } from "./types";

type LegacySlice = "payTo" | "spendFrom";

function storedBody(state: unknown): unknown {
	if (isRecord(state) && "version" in state && "data" in state) {
		return state.data;
	}
	return state;
}

function isHexKey(value: string): boolean {
	return HexKeySchema.safeParse(value).success;
}

export function extractLegacySources(state: unknown): unknown[] {
	const body = storedBody(state);
	if (Array.isArray(body)) {
		return body.filter(isRecord);
	}
	if (isRecord(body) && isRecord(body.sources)) {
		return Object.values(body.sources).filter(isRecord);
	}
	return [];
}

function readString(raw: Record<string, unknown>, key: string): string | undefined {
	const value = raw[key];
	return typeof value === "string" ? value : undefined;
}

function readBoolean(raw: Record<string, unknown>, key: string): boolean | undefined {
	const value = raw[key];
	return typeof value === "boolean" ? value : undefined;
}

function readNprofile(pasteField: string): { lpk: string; relays: string[] } | undefined {
	try {
		const decoded = nip19.decode(pasteField);
		if (decoded.type !== "nprofile") return undefined;
		const lpk = decoded.data.pubkey.toLowerCase();
		if (!isHexKey(lpk)) return undefined;

		const relays: string[] = [];
		for (const relay of decoded.data.relays ?? []) {
			const parsed = WsUrlSchema.safeParse(relay);
			if (parsed.success) relays.push(parsed.data);
		}
		return { lpk, relays };
	} catch {
		return undefined;
	}
}

function keysAreAbsent(keys: unknown): boolean {
	if (!isRecord(keys)) return true;
	const { privateKey, publicKey } = keys;
	return typeof privateKey !== "string" || privateKey.length === 0
		|| typeof publicKey !== "string" || publicKey.length === 0;
}

function readKeyPair(keys: unknown): NostrKeyPair | undefined {
	if (!isRecord(keys)) return undefined;
	if (typeof keys.privateKey !== "string" || typeof keys.publicKey !== "string") return undefined;

	const privateKey = keys.privateKey.trim().toLowerCase();
	const publicKey = keys.publicKey.trim().toLowerCase();
	if (!isHexKey(privateKey) || !isHexKey(publicKey)) return undefined;

	try {
		if (getPublicKey(hexToBytes(privateKey)) !== publicKey) return undefined;
	} catch {
		return undefined;
	}
	return { privateKey, publicKey };
}

function readDeviceKeyPair(devicePrivateKey: string | undefined): NostrKeyPair | undefined {
	if (!devicePrivateKey) return undefined;

	return {
		privateKey: devicePrivateKey,
		publicKey: getPublicKey(hexToBytes(devicePrivateKey)),
	};
}

function resolveKeys(keys: unknown, devicePrivateKey: string | undefined): NostrKeyPair | undefined {
	if (keysAreAbsent(keys)) return readDeviceKeyPair(devicePrivateKey);
	return readKeyPair(keys);
}

export function normalizeLegacySource(
	slice: LegacySlice,
	raw: unknown,
	devicePrivateKey: string | undefined,
): SourceToMigrate | undefined {
	if (!isRecord(raw)) return undefined;

	const pasteField = readString(raw, "pasteField");
	if (!pasteField || !pasteField.toLowerCase().startsWith("nprofile")) return undefined;

	const profile = readNprofile(pasteField);
	if (!profile) return undefined;

	const keys = resolveKeys(raw.keys, devicePrivateKey);
	if (!keys) return undefined;

	const source: SourceToMigrate = {
		slice,
		id: `${profile.lpk}-${keys.publicKey}`,
		lpk: profile.lpk,
		relays: profile.relays,
		keys,
	};

	const label = readString(raw, "label");
	if (label !== undefined) source.label = label;

	if (slice === "payTo") {
		source.vanityName = readString(raw, "vanityName");
		source.bridgeUrl = readString(raw, "bridgeUrl");
		source.isNdebitDiscoverable = readBoolean(raw, "isNdebitDiscoverable");
		return source;
	}

	source.adminToken = readString(raw, "adminToken");
	return source;
}
