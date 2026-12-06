import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TokensData } from "sanctum-sdk";
import { SANCTUM_URL } from "@/constants";

const storageMap = vi.hoisted(() => new Map<string, string>());

vi.mock("@capacitor/core", () => ({
	Capacitor: { isNativePlatform: () => false },
}));

vi.mock("@/storage/redux-persist-ionic-storage-adapter", () => ({
	default: {
		getItem: vi.fn(async (key: string) => storageMap.get(key) ?? null),
		setItem: vi.fn(async (key: string, value: string) => {
			storageMap.set(key, value);
		}),
		removeItem: vi.fn(async (key: string) => {
			storageMap.delete(key);
		}),
	},
}));

import {
	createSanctumTokenDataAdapter,
	deleteSanctumTokens,
	readSanctumTokens,
	sanctumStorageLockScope,
	writeSanctumTokens,
	writeSanctumTokensIf,
	writeSanctumTokensIfNewer,
} from "./sanctumTokensStore";

const PUBKEY = "c".repeat(64);
const OTHER_PUBKEY = "d".repeat(64);
const EXPECTED_LOCK = `sanctum-sdk-storage:${SANCTUM_URL.replace(/\/+$/, "")}:${PUBKEY}`;

function makeTokens(overrides: Partial<TokensData> = {}): TokensData {
	return {
		access_token: "access-1",
		refresh_token: "refresh-1",
		identifier: "user@example.com",
		account_identifier: "use...@example.com",
		expires_at: 2_000,
		refresh_expires_at: 10_000,
		...overrides,
	};
}

describe("sanctumTokensStore", () => {
	beforeEach(() => {
		storageMap.clear();
		vi.clearAllMocks();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it("acquires SanctumDK's shared storage lock on write, delete, and conditional migration", async () => {
		const requestedLocks: string[] = [];
		const tails = new Map<string, Promise<unknown>>();
		vi.stubGlobal("navigator", {
			locks: {
				request: (name: string, fn: () => Promise<unknown>) => {
					requestedLocks.push(name);
					const prev = tails.get(name) ?? Promise.resolve();
					const run = prev.then(fn, fn);
					tails.set(name, run.catch(() => {}));
					return run;
				},
			},
		});

		await writeSanctumTokens(PUBKEY, makeTokens({ expires_at: 3_000 }));
		await writeSanctumTokensIfNewer(PUBKEY, makeTokens({ expires_at: 2_000, refresh_token: "stale" }));
		expect((await readSanctumTokens(PUBKEY))?.refresh_token).toBe("refresh-1");

		await writeSanctumTokensIfNewer(PUBKEY, makeTokens({ expires_at: 4_000, refresh_token: "newer" }));
		expect((await readSanctumTokens(PUBKEY))?.refresh_token).toBe("newer");

		await deleteSanctumTokens(PUBKEY);
		expect(await readSanctumTokens(PUBKEY)).toBeNull();

		expect(requestedLocks).toEqual([
			EXPECTED_LOCK,
			EXPECTED_LOCK,
			EXPECTED_LOCK,
			EXPECTED_LOCK,
		]);
	});

	it("does not re-enter navigator.locks inside createSanctumTokenDataAdapter", async () => {
		const lockSpy = vi.fn((_name: string, fn: () => Promise<unknown>) => fn());
		vi.stubGlobal("navigator", { locks: { request: lockSpy } });

		const adapter = createSanctumTokenDataAdapter(PUBKEY);
		expect(adapter.lockScope).toBe(sanctumStorageLockScope(PUBKEY));
		await adapter.setTokenData(makeTokens());
		expect((await adapter.getTokenData())?.refresh_token).toBe("refresh-1");
		await adapter.clearTokenData();
		expect(await adapter.getTokenData()).toBeNull();
		expect(lockSpy).not.toHaveBeenCalled();
	});

	it("isolates storage locks per profile so a stalled profile lock does not block another profile", async () => {
		vi.stubGlobal("navigator", {});
		await writeSanctumTokens(PUBKEY, makeTokens({ refresh_token: "a-init" }));

		const sharedQueues = (globalThis as unknown as Record<PropertyKey, Map<string, Promise<unknown>>>)[
			Symbol.for("sanctum-sdk.lockQueues")
		];
		// Permanently wedge PUBKEY's fallback lock queue.
		sharedQueues.set(EXPECTED_LOCK, new Promise<void>(() => undefined));

		// Writing tokens for OTHER_PUBKEY must still complete immediately.
		await writeSanctumTokens(OTHER_PUBKEY, makeTokens({ refresh_token: "b-fresh" }));
		expect((await readSanctumTokens(OTHER_PUBKEY))?.refresh_token).toBe("b-fresh");
		sharedQueues.delete(EXPECTED_LOCK);
	});

	it("serializes overlapping writes via fallback queue when navigator.locks is unavailable", async () => {
		vi.stubGlobal("navigator", {});
		const order: string[] = [];

		await writeSanctumTokens(PUBKEY, makeTokens({ expires_at: 1_000, refresh_token: "r1" }));

		const first = writeSanctumTokensIfNewer(
			PUBKEY,
			makeTokens({ expires_at: 5_000, refresh_token: "r5" }),
		).then(() => {
			order.push("first");
		});
		const second = writeSanctumTokensIfNewer(
			PUBKEY,
			makeTokens({ expires_at: 3_000, refresh_token: "r3" }),
		).then(() => {
			order.push("second");
		});

		await Promise.all([first, second]);

		expect(order).toEqual(["first", "second"]);
		expect((await readSanctumTokens(PUBKEY))?.refresh_token).toBe("r5");
	});

	it("shares the global fallback queue with SanctumDK so stale clears never interleave with fresh sign-in writes", async () => {
		vi.stubGlobal("navigator", {});
		const expired = makeTokens({ refresh_token: "r-expired" });
		const fresh = makeTokens({ refresh_token: "r-fresh" });
		await writeSanctumTokens(PUBKEY, expired);

		const sharedQueues = (globalThis as unknown as Record<PropertyKey, Map<string, Promise<unknown>>>)[
			Symbol.for("sanctum-sdk.lockQueues")
		];
		expect(sharedQueues).toBeInstanceOf(Map);

		const adapter = createSanctumTokenDataAdapter(PUBKEY);
		let releaseRead!: () => void;
		const readStarted = new Promise<void>((resolve) => {
			releaseRead = resolve;
		});
		let allowDelete!: () => void;
		const gateDelete = new Promise<void>((resolve) => {
			allowDelete = resolve;
		});

		// Simulate SanctumDK's SessionManager.clearIfRefreshMatches acquiring the shared fallback queue.
		const sdkClear = (() => {
			const prev = sharedQueues.get(EXPECTED_LOCK) ?? Promise.resolve();
			const run = prev.then(async () => {
				const latest = await adapter.getTokenData();
				releaseRead();
				await gateDelete;
				if (latest?.refresh_token === "r-expired") {
					await adapter.clearTokenData();
				}
			});
			sharedQueues.set(EXPECTED_LOCK, run.then(() => undefined, () => undefined));
			return run;
		})();

		await readStarted;
		const walletSignIn = writeSanctumTokens(PUBKEY, fresh);
		allowDelete();

		await Promise.all([sdkClear, walletSignIn]);
		expect((await readSanctumTokens(PUBKEY))?.refresh_token).toBe("r-fresh");
	});

	it("skips writing inside writeSanctumTokensIf when predicate turns false while waiting on lock", async () => {
		vi.stubGlobal("navigator", {});
		await writeSanctumTokens(PUBKEY, makeTokens({ refresh_token: "existing" }));

		let releaseHolder!: () => void;
		const holder = writeSanctumTokensIf(
			PUBKEY,
			makeTokens({ refresh_token: "holder" }),
			() => false,
		);
		await holder;

		const sharedQueues = (globalThis as unknown as Record<PropertyKey, Map<string, Promise<unknown>>>)[
			Symbol.for("sanctum-sdk.lockQueues")
		];
		const blocker = new Promise<void>((resolve) => {
			releaseHolder = resolve;
		});
		sharedQueues.set(EXPECTED_LOCK, blocker);

		let allow = true;
		const queuedWrite = writeSanctumTokensIf(
			PUBKEY,
			makeTokens({ refresh_token: "superseded" }),
			() => allow,
		);
		allow = false;
		releaseHolder();

		expect(await queuedWrite).toBe(false);
		expect((await readSanctumTokens(PUBKEY))?.refresh_token).toBe("existing");
	});

	it("passes current on-disk tokens into writeSanctumTokensIf inside the lock so stale sign-ins never overwrite newer tokens", async () => {
		vi.stubGlobal("navigator", {});
		const newer = makeTokens({ refresh_token: "r2", expires_at: 20_000, refresh_expires_at: 60_000 });
		const older = makeTokens({ refresh_token: "r1", expires_at: 10_000, refresh_expires_at: 50_000 });
		await writeSanctumTokens(PUBKEY, newer);

		let observedOnDisk: TokensData | null = null;
		const wrote = await writeSanctumTokensIf(PUBKEY, older, (onDisk) => {
			observedOnDisk = onDisk;
			return !onDisk || onDisk.refresh_expires_at < older.refresh_expires_at;
		});

		expect(wrote).toBe(false);
		expect(observedOnDisk).toEqual(newer);
		expect((await readSanctumTokens(PUBKEY))?.refresh_token).toBe("r2");
	});
});
