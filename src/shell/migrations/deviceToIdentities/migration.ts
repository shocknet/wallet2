import type { TokensData } from "sanctum-sdk";
import { generateNewKeyPair } from "@/Api/helpers";
import { NOSTR_RELAYS } from "@/constants";
import { getExtentionsWithRetries } from "@/lib/nip07Extension";
import { HexKeySchema } from "@/lib/regex";
import { identitiesSelectors } from "@/State/identitiesRegistry/slice";
import { storeSignInSession } from "@/State/identitiesRegistry/helpers/sanctumSignIn";
import { createIdentity, type CreateIdentityInput } from "@/State/identitiesRegistry/thunks";
import { IdentityType } from "@/State/identitiesRegistry/types";
import type { AppThunk, AppThunkDispatch } from "@/State/store/store";
import z from "zod";
import {
	DeviceToIdentitiesMigrationError,
	toDeviceToIdentitiesMigrationFailure,
	type DeviceToIdentitiesMigrationFailure,
} from "./errors";
import { isRecord, parseJson } from "./legacySources/legacyJson";
import { extractLegacySources, normalizeLegacySource } from "./legacySources/legacyMigration";
import { migrateToDocs } from "./legacySources/migrateToDocs";
import type { SourceToMigrate } from "./legacySources/types";
import {
	clearLegacyBackupState,
	clearLegacyDeviceStorage,
	getNostrPrivateKey,
	getSanctumAccessToken,
} from "./cleanupLegacyDeviceStorage";
import {
	SanctumLegacyUpgradeRefusedError,
	upgradeLegacySanctumAccessToken,
} from "./sanctumUpgrade";

type DeviceToIdentitiesMigrationResult =
	| { ok: true }
	| { ok: false; failure: DeviceToIdentitiesMigrationFailure };

const localSlices = ["payTo", "spendFrom"] as const;

const legacyBackupStateSchema = z.object({
	subbedToBackUp: z.boolean(),
	usingSanctum: z.boolean(),
	usingExtension: z.boolean(),
});

/**
 * Collects the sources stored on this device, then creates one identity for them.
 * If the device was subscribed to remote backups, this subscription is used to fetch legacy remote backups
 * and also act as the new identity's pubkey.
 * A later startShell sees that identity and does not create another one.
 * Legacy device storage is cleared once this migration has succeeded, including
 * when an identity already exists. A failure leaves it in place for the retry.
 */
export const runDeviceToIdentitiesMigration = (): AppThunk<
	Promise<DeviceToIdentitiesMigrationResult>
> => async (dispatch, getState) => {
	try {
		if (identitiesSelectors.selectTotal(getState()) > 0) {
			clearLegacyDeviceStorage();
			return { ok: true };
		}

		const localSources = collectLocalSources();
		await openIdentityFor(dispatch, readBackupKind(), localSources);
		clearLegacyDeviceStorage();
		return { ok: true };
	} catch (error) {
		if (!(error instanceof DeviceToIdentitiesMigrationError)) {
			throw error;
		}
		return {
			ok: false,
			failure: toDeviceToIdentitiesMigrationFailure(error),
		};
	}
};

function collectLocalSources(): SourceToMigrate[] {
	const storedKey = HexKeySchema.safeParse(getNostrPrivateKey());
	const devicePrivateKey = storedKey.success ? storedKey.data : undefined;
	const sources: SourceToMigrate[] = [];
	for (const slice of localSlices) {
		const raw = localStorage.getItem(slice);
		if (!raw) continue;
		const state = parseJson(raw);
		if (state === undefined) continue;
		for (const entry of extractLegacySources(state)) {
			const normalized = normalizeLegacySource(slice, entry, devicePrivateKey);
			if (normalized) sources.push(normalized);
		}
	}
	return sources;
}

type BackupKind = "none" | "sanctum" | "extension";

function readBackupKind(): BackupKind {
	const stored = localStorage.getItem("backupState");
	if (!stored) return "none";

	const parsed = parseJson(stored);
	const state = isRecord(parsed) && "version" in parsed && "data" in parsed
		? parsed.data
		: parsed;
	const backup = legacyBackupStateSchema.safeParse(state);
	if (!backup.success) return "none";
	if (!backup.data.subbedToBackUp) return "none";
	if (backup.data.usingSanctum) return "sanctum";
	if (backup.data.usingExtension) return "extension";
	return "none";
}

export function legacyBackupSelectsSanctumOrExtension(): boolean {
	const kind = readBackupKind();
	return kind === "sanctum" || kind === "extension";
}

async function openIdentityFor(
	dispatch: AppThunkDispatch,
	kind: BackupKind,
	localSources: SourceToMigrate[],
): Promise<void> {
	if (kind === "none") {
		await createLocalKeyIdentity(dispatch, localSources);
		return;
	}

	if (kind === "sanctum") {
		const legacyAccessToken = getSanctumAccessToken();
		if (!legacyAccessToken) {
			clearLegacyBackupState();
			await createLocalKeyIdentity(dispatch, localSources);
			return;
		}

		try {
			const tokensData = await upgradeLegacySanctumAccessToken(legacyAccessToken);
			const pubkey = await sanctumPubkeyFromTokens(tokensData);
			await createMigratedIdentity(dispatch, {
				type: IdentityType.SANCTUM,
				label: "My Sanctum Identity",
				pubkey,
			}, localSources);
		} catch (error) {
			if (error instanceof SanctumLegacyUpgradeRefusedError) {
				clearLegacyBackupState();
				await createLocalKeyIdentity(dispatch, localSources);
				return;
			}
			throw error;
		}
		return;
	}

	await verifyExtension();
	await createMigratedIdentity(dispatch, {
		type: IdentityType.NIP07,
		label: "My Nostr Extension Identity",
		relays: NOSTR_RELAYS,
	}, localSources);
}

async function createLocalKeyIdentity(
	dispatch: AppThunkDispatch,
	localSources: SourceToMigrate[],
): Promise<void> {
	if (localSources.length === 0) return;
	const keyPair = generateNewKeyPair();
	await createMigratedIdentity(dispatch, {
		type: IdentityType.LOCAL_KEY,
		privkey: keyPair.privateKey,
		label: "My Nostr pair Identity",
		relays: NOSTR_RELAYS,
	}, localSources);
}

async function sanctumPubkeyFromTokens(tokensData: TokensData): Promise<string> {
	try {
		return await storeSignInSession(tokensData);
	} catch (error) {
		if (error instanceof DeviceToIdentitiesMigrationError) throw error;
		const message = error instanceof Error ? error.message : String(error);
		throw new DeviceToIdentitiesMigrationError(
			"Could not create identity",
			"The profile for these sources could not be created. The sources stored on this device are still here.",
			message,
		);
	}
}

async function createMigratedIdentity(
	dispatch: AppThunkDispatch,
	input: CreateIdentityInput,
	localSources: SourceToMigrate[],
): Promise<void> {
	try {
		await dispatch(createIdentity(input, migrateToDocs(localSources)));
	} catch (error) {
		if (error instanceof DeviceToIdentitiesMigrationError) throw error;
		const message = error instanceof Error ? error.message : String(error);
		throw new DeviceToIdentitiesMigrationError(
			"Could not create identity",
			"The profile for these sources could not be created. The sources stored on this device are still here.",
			message,
		);
	}
}

const keepLocalSourcesDetail = "Continue with local sources keeps the sources stored on this device and leaves that backup subscription behind.";

async function verifyExtension(): Promise<void> {
	const ext = await getExtentionsWithRetries();
	if (!ext) {
		throw new DeviceToIdentitiesMigrationError(
			"Nostr extension not found",
			"This wallet was backing up through a Nostr browser extension, and that extension is not available now.",
			`Open the extension you used before, or install it again, then try again. ${keepLocalSourcesDetail}`,
		);
	}
	if (!ext.nip44 && !ext.nip04) {
		throw new DeviceToIdentitiesMigrationError(
			"Nostr extension cannot encrypt",
			"This wallet was backing up through a Nostr browser extension, and the extension that is installed cannot encrypt those backups.",
			`Use an extension that supports NIP-44 or NIP-04, then try again. ${keepLocalSourcesDetail}`,
		);
	}

	let pubkey: string;
	try {
		pubkey = await ext.getPublicKey();
	} catch {
		throw new DeviceToIdentitiesMigrationError(
			"Nostr extension account unavailable",
			"This wallet was backing up through a Nostr browser extension, and that extension has no account unlocked.",
			`Unlock the account you used before, then try again. ${keepLocalSourcesDetail}`,
		);
	}
	if (!HexKeySchema.safeParse(pubkey).success) {
		throw new DeviceToIdentitiesMigrationError(
			"Nostr extension account unavailable",
			"This wallet was backing up through a Nostr browser extension, and that extension did not return an account.",
			`Unlock the account you used before, then try again. ${keepLocalSourcesDetail}`,
		);
	}
}
