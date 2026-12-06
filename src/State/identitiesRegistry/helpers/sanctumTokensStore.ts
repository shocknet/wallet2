import { Capacitor } from "@capacitor/core";
import type { TokenDataAdapter, TokensData } from "sanctum-sdk";
import { SANCTUM_URL } from "@/constants";
import IonicStorageAdapter from "@/storage/redux-persist-ionic-storage-adapter";
import {
	deleteSanctumSession,
	getSanctumTokensData,
	sanctumTokensStorageKey,
	setSanctumTokensData,
} from "./secureSecrets";

const SANCTUM_BASE_URL = SANCTUM_URL.replace(/\/+$/, "");
const FALLBACK_LOCK_QUEUES_KEY = Symbol.for("sanctum-sdk.lockQueues");

export type ScopedTokenDataAdapter = TokenDataAdapter & {
	lockScope?: string;
};

export function sanctumStorageLockScope(pubkey: string): string {
	return `${SANCTUM_BASE_URL}:${pubkey}`;
}

function sanctumStorageLockName(pubkey: string): string {
	return `sanctum-sdk-storage:${sanctumStorageLockScope(pubkey)}`;
}

function getFallbackLockQueues(): Map<string, Promise<unknown>> {
	const host = globalThis as Record<PropertyKey, unknown>;
	let queues = host[FALLBACK_LOCK_QUEUES_KEY] as Map<string, Promise<unknown>> | undefined;
	if (!queues) {
		queues = new Map<string, Promise<unknown>>();
		host[FALLBACK_LOCK_QUEUES_KEY] = queues;
	}
	return queues;
}

function withFallbackStorageLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
	const fallbackLockQueues = getFallbackLockQueues();
	const prev = fallbackLockQueues.get(name) ?? Promise.resolve();
	const next = prev.then(fn, fn);
	const tail = next.then(
		() => undefined,
		() => undefined,
	);
	fallbackLockQueues.set(name, tail);
	void tail.then(() => {
		if (fallbackLockQueues.get(name) === tail) {
			fallbackLockQueues.delete(name);
		}
	});
	return next;
}

export async function withSanctumStorageLock<T>(
	pubkey: string,
	fn: () => Promise<T>,
): Promise<T> {
	const lockName = sanctumStorageLockName(pubkey);
	const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
	if (!locks) {
		return withFallbackStorageLock(lockName, fn);
	}
	return locks.request(lockName, fn);
}

export async function readSanctumTokens(pubkey: string): Promise<TokensData | null> {
	if (Capacitor.isNativePlatform()) {
		return getSanctumTokensData(sanctumTokensStorageKey(pubkey));
	}
	const raw = await IonicStorageAdapter.getItem(sanctumTokensStorageKey(pubkey));
	if (!raw) return null;
	try {
		return JSON.parse(raw) as TokensData;
	} catch {
		return null;
	}
}

async function writeSanctumTokensRaw(
	pubkey: string,
	tokensData: TokensData,
): Promise<void> {
	if (Capacitor.isNativePlatform()) {
		await setSanctumTokensData(pubkey, tokensData);
		return;
	}
	await IonicStorageAdapter.setItem(sanctumTokensStorageKey(pubkey), JSON.stringify(tokensData));
}

async function deleteSanctumTokensRaw(pubkey: string): Promise<void> {
	if (Capacitor.isNativePlatform()) {
		await deleteSanctumSession(sanctumTokensStorageKey(pubkey));
		return;
	}
	await IonicStorageAdapter.removeItem(sanctumTokensStorageKey(pubkey));
}

export function isStoredSanctumTokenNewer(
	onDisk: TokensData,
	candidate: TokensData,
): boolean {
	if (onDisk.refresh_expires_at !== candidate.refresh_expires_at) {
		return onDisk.refresh_expires_at > candidate.refresh_expires_at;
	}
	return onDisk.expires_at > candidate.expires_at;
}

export async function writeSanctumTokens(
	pubkey: string,
	tokensData: TokensData,
): Promise<void> {
	await withSanctumStorageLock(pubkey, () => writeSanctumTokensRaw(pubkey, tokensData));
}

export async function writeSanctumTokensIf(
	pubkey: string,
	tokensData: TokensData,
	shouldWrite: (onDisk: TokensData | null) => boolean,
): Promise<boolean> {
	return withSanctumStorageLock(pubkey, async () => {
		const onDisk = await readSanctumTokens(pubkey);
		if (!shouldWrite(onDisk)) return false;
		await writeSanctumTokensRaw(pubkey, tokensData);
		return true;
	});
}

export async function deleteSanctumTokens(pubkey: string): Promise<void> {
	await withSanctumStorageLock(pubkey, () => deleteSanctumTokensRaw(pubkey));
}

export async function writeSanctumTokensIfNewer(
	pubkey: string,
	candidate: TokensData,
): Promise<void> {
	await withSanctumStorageLock(pubkey, async () => {
		const onDisk = await readSanctumTokens(pubkey);
		if (
			onDisk &&
			(isStoredSanctumTokenNewer(onDisk, candidate) ||
				(onDisk.refresh_expires_at === candidate.refresh_expires_at &&
					onDisk.expires_at === candidate.expires_at))
		) {
			return;
		}
		await writeSanctumTokensRaw(pubkey, candidate);
	});
}

// SanctumDK's SessionManager already acquires `sanctum-sdk-storage:<lockScope>`
// around set/clear operations, so the adapter performs raw I/O to avoid re-entrant lock deadlocks.
export function createSanctumTokenDataAdapter(pubkey: string): ScopedTokenDataAdapter {
	return {
		lockScope: sanctumStorageLockScope(pubkey),
		getTokenData: () => readSanctumTokens(pubkey),
		setTokenData: (tokensData) => writeSanctumTokensRaw(pubkey, tokensData),
		clearTokenData: () => deleteSanctumTokensRaw(pubkey),
	};
}
