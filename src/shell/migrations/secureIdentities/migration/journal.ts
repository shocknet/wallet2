import z from "zod";
import IonicStorageAdapter from "@/storage/redux-persist-ionic-storage-adapter";

export type MigrationJournal = {
	dataKey: string;
	wrappedDataKeyCiphertext: string;
	topics: { topicId: string; sourceId: string }[];
};

const journalSchema = z.object({
	dataKey: z.string().min(1),
	wrappedDataKeyCiphertext: z.string().min(1),
	topics: z.array(z.object({
		topicId: z.string(),
		sourceId: z.string(),
	})),
}).loose();

export class MigrationJournalUnreadableError extends Error {
	readonly name = "MigrationJournalUnreadableError";

	constructor() {
		super("The identity migration journal could not be read.");
	}
}

const migrationJournalKeyPrefix = "__secure_identities_migration_journal_v1__/";

export function migrationJournalStorageKey(pubkey: string): string {
	return `${migrationJournalKeyPrefix}${pubkey}`;
}

/**
 * Delete journals whose pubkey is not in the bag about to be written.
 * The secure record already holds the wrapped key, so the raw key is leftover.
 */
export async function deleteMigrationJournalsAbsentFromBag(
	pubkeys: ReadonlySet<string>,
): Promise<void> {
	const keys = await IonicStorageAdapter.keys();
	for (const key of keys) {
		if (!key.startsWith(migrationJournalKeyPrefix)) continue;
		const pubkey = key.slice(migrationJournalKeyPrefix.length);
		if (pubkey.length === 0 || pubkeys.has(pubkey)) continue;
		await deleteMigrationJournal(pubkey);
	}
}

export async function readMigrationJournal(
	pubkey: string,
): Promise<MigrationJournal | null> {
	const raw = await IonicStorageAdapter.getItem(migrationJournalStorageKey(pubkey));
	if (!raw) {
		return null;
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new MigrationJournalUnreadableError();
	}

	const result = journalSchema.safeParse(parsed);
	if (!result.success) {
		throw new MigrationJournalUnreadableError();
	}

	return result.data;
}

export async function writeMigrationJournal(
	pubkey: string,
	journal: MigrationJournal,
): Promise<void> {
	await IonicStorageAdapter.setItem(migrationJournalStorageKey(pubkey), JSON.stringify(journal));
}

export async function deleteMigrationJournal(pubkey: string): Promise<void> {
	await IonicStorageAdapter.removeItem(migrationJournalStorageKey(pubkey));
}
