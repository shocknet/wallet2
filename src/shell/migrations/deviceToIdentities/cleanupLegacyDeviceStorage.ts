import { NOSTR_PRIVATE_KEY_STORAGE_KEY, SANCTUM_ACCESS_TOKEN_STORAGE_KEY } from "@/constants";

const legacyDeviceLocalStorageKeys = [
	"payTo",
	"spendFrom",
	"backupState",
	NOSTR_PRIVATE_KEY_STORAGE_KEY,
] as const;

export function getNostrPrivateKey(): string | null {
	return localStorage.getItem(NOSTR_PRIVATE_KEY_STORAGE_KEY);
}

export function getSanctumAccessToken(): string | null {
	return localStorage.getItem(SANCTUM_ACCESS_TOKEN_STORAGE_KEY);
}

export function clearLegacyBackupState(): void {
	localStorage.removeItem("backupState");
}

export function clearLegacyDeviceStorage(): void {
	for (const key of legacyDeviceLocalStorageKeys) {
		localStorage.removeItem(key);
	}

	localStorage.removeItem(SANCTUM_ACCESS_TOKEN_STORAGE_KEY);
}
