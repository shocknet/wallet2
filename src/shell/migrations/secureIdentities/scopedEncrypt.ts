import {
	encryptStringAesGcm,
	isAesGcmEnvelope,
} from "@/lib/aesGcm";
import IonicStorageAdapter from "@/storage/redux-persist-ionic-storage-adapter";
import { identityModule } from "@/State/scoped/backups/identity/slice";
import { sourcesModule } from "@/State/scoped/backups/sources/slice";
import type { SourcesState } from "@/State/scoped/backups/sources/state";
import { SecureIdentitiesMigrationError } from "./errors";

export async function encryptIdentityScopedSlices(args: {
	pubkey: string;
	dataKey: CryptoKey;
}): Promise<void> {
	try {
		await encryptScopedSlice({
			identityId: args.pubkey,
			sliceName: "identity",
			dataKey: args.dataKey,
		});
		await encryptScopedSlice({
			identityId: args.pubkey,
			sliceName: "sources",
			dataKey: args.dataKey,
		});
	} catch (error) {
		throw new SecureIdentitiesMigrationError(
			"Could not encrypt profile data",
			error instanceof Error
				? error.message
				: "Failed to encrypt identity scoped storage.",
			args.pubkey,
			["retry", "drop"],
			{ cause: error },
		);
	}
}

async function encryptScopedSlice(args: {
	identityId: string;
	sliceName: "identity" | "sources";
	dataKey: CryptoKey;
}): Promise<void> {
	const persistKey =
		args.sliceName === "identity"
			? `persist:${identityModule.persistKey(args.identityId)}`
			: `persist:${sourcesModule.persistKey(args.identityId)}`;

	const raw = await IonicStorageAdapter.getItem(persistKey);
	if (!raw) {
		return;
	}

	try {
		const parsed = JSON.parse(raw);
		if (isAesGcmEnvelope(parsed)) {
			return;
		}
	} catch {
		// plaintext → encrypt below
	}

	const envelope = await encryptStringAesGcm({
		key: args.dataKey,
		plaintext: raw,
		aad: {
			identityId: args.identityId,
			sliceName: args.sliceName,
		},
	});
	await IonicStorageAdapter.setItem(persistKey, JSON.stringify(envelope));
}

/** Best-effort topic harvest from still-plaintext sources persist. */
export async function readTopicIdsFromPlaintextSources(
	pubkey: string,
): Promise<{ topicId: string; sourceId: string }[]> {
	const sourcesSliceSerialized = await IonicStorageAdapter.getItem(
		`persist:${sourcesModule.persistKey(pubkey)}`,
	);
	if (!sourcesSliceSerialized) {
		return [];
	}

	let parsedOnce: unknown;
	try {
		parsedOnce = JSON.parse(sourcesSliceSerialized);
	} catch {
		return [];
	}

	if (isAesGcmEnvelope(parsedOnce)) {
		return [];
	}

	const parsedTwice: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(
		parsedOnce as Record<string, unknown>,
	)) {
		if (typeof value !== "string") {
			parsedTwice[key] = value;
			continue;
		}
		try {
			parsedTwice[key] = JSON.parse(value);
		} catch {
			parsedTwice[key] = value;
		}
	}

	const metadataEntities = (
		(parsedTwice as unknown as SourcesState).metadata?.entities ?? {}
	) as SourcesState["metadata"]["entities"];

	return Object.values(metadataEntities)
		.filter((meta): meta is NonNullable<typeof meta> => Boolean(meta))
		.filter((meta) => Boolean(meta.topicId))
		.map((meta) => ({ topicId: meta.topicId!, sourceId: meta.id }));
}
