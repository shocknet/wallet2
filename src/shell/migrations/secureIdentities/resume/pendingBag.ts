import z from "zod";
import { HexKeySchema } from "@/lib/regex";
import { IdentityType } from "@/State/identitiesRegistry/types";
import IonicStorageAdapter from "@/storage/redux-persist-ionic-storage-adapter";
import type { IdentityV0 } from "../identityV0";

export const SECURE_IDENTITIES_PENDING_V0_KEY =
	"__secure_identities_pending_v0_v1__";

const identityBaseShape = {
	pubkey: HexKeySchema,
	label: z.string(),
	createdAt: z.number(),
	lastUsedAt: z.number().optional(),
};

export const identityV0Schema = z.union([
	z.object({
		...identityBaseShape,
		type: z.literal(IdentityType.LOCAL_KEY),
		privkey: HexKeySchema,
		relays: z.array(z.string()),
	}).loose(),
	z.object({
		...identityBaseShape,
		type: z.literal(IdentityType.SANCTUM),
		accessToken: z.string().min(1),
	}).loose(),
	z.object({
		...identityBaseShape,
		type: z.literal(IdentityType.NIP07),
		relays: z.array(z.string()),
	}).loose(),
]);

export const pendingV0BagSchema = z.array(identityV0Schema);

export class PendingV0BagUnreadableError extends Error {
	readonly name = "PendingV0BagUnreadableError";

	constructor() {
		super("The pending identity bag could not be read.");
	}
}

export async function readPendingV0Bag(): Promise<IdentityV0[]> {
	const raw = await IonicStorageAdapter.getItem(SECURE_IDENTITIES_PENDING_V0_KEY);
	if (!raw) {
		return [];
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new PendingV0BagUnreadableError();
	}

	const result = pendingV0BagSchema.safeParse(parsed);
	if (!result.success) {
		throw new PendingV0BagUnreadableError();
	}

	return result.data;
}

export async function writePendingV0Bag(identities: IdentityV0[]): Promise<void> {
	if (identities.length === 0) {
		await IonicStorageAdapter.removeItem(SECURE_IDENTITIES_PENDING_V0_KEY);
		return;
	}

	await IonicStorageAdapter.setItem(
		SECURE_IDENTITIES_PENDING_V0_KEY,
		JSON.stringify(identities),
	);
}

export async function removePendingV0Identity(pubkey: string): Promise<void> {
	const current = await readPendingV0Bag();
	await writePendingV0Bag(current.filter((identity) => identity.pubkey !== pubkey));
}
