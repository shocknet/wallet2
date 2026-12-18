import { bytesToHex } from "@noble/hashes/utils";
import { generateSecretKey, getPublicKey } from "nostr-tools";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { appStateReducer } from "@/State/appState/slice";
import { fetchLegacyRemoteSources } from "@/shell/migrations/deviceToIdentities";
import { identitiesRegistrySlice } from "../slice";
import { fetchNip78Event } from "../helpers/nostr";
import { IdentityType, type IdentityKeys, type PendingSourceDoc } from "../types";
import { configureStore } from "@reduxjs/toolkit";
import type { AppThunkDispatch } from "@/State/store/store";
import { createIdentity } from "./createIdentity";

vi.mock("../helpers/nostr", () => ({
	fetchNip78Event: vi.fn(async () => ""),
}));

vi.mock("@/shell/migrations/deviceToIdentities/legacySources/legacyBackups", () => ({
	fetchLegacyRemoteSources: vi.fn(async () => []),
}));

const fetchNip78EventMock = vi.mocked(fetchNip78Event);
const fetchLegacyRemoteSourcesMock = vi.mocked(fetchLegacyRemoteSources);

const relays = ["wss://relay.example"];

function localKey(label: string) {
	const secretKey = generateSecretKey();
	const privkey = bytesToHex(secretKey);
	const pubkey = getPublicKey(secretKey);
	return {
		pubkey,
		privkey,
		input: {
			type: IdentityType.LOCAL_KEY as const,
			privkey,
			label,
			relays,
		},
	};
}

function testStore() {
	return configureStore({
		reducer: {
			identitiesRegistry: identitiesRegistrySlice.reducer,
			appState: appStateReducer,
		},
	});
}

let store: ReturnType<typeof testStore>;
let dispatch: AppThunkDispatch;

beforeEach(() => {
	store = testStore();
	dispatch = store.dispatch as unknown as AppThunkDispatch;
	fetchNip78EventMock.mockReset();
	fetchNip78EventMock.mockResolvedValue("");
	fetchLegacyRemoteSourcesMock.mockReset();
	fetchLegacyRemoteSourcesMock.mockResolvedValue([]);
});

describe("createIdentity", () => {
	it("stores a local identity without activating it", async () => {
		const alice = localKey("alice");

		const runtime = await dispatch(createIdentity(alice.input));

		const stored = store.getState().identitiesRegistry.entities[alice.pubkey] as IdentityKeys;
		expect(stored).toMatchObject({
			type: IdentityType.LOCAL_KEY,
			pubkey: alice.pubkey,
			label: "alice",
			relays,
			localSecret: { storage: "inline", privateKey: alice.privkey },
			wrappedDataKey: { storage: "inline" },
		});
		expect(stored.wrappedDataKey.storage).toBe("inline");
		if (stored.wrappedDataKey.storage === "inline") {
			expect(stored.wrappedDataKey.wrappedDataKeyCiphertext.length).toBeGreaterThan(0);
		}
		expect(runtime).toMatchObject({
			type: IdentityType.LOCAL_KEY,
			pubkey: alice.pubkey,
			privateKey: alice.privkey,
			relays,
		});
		expect(store.getState().identitiesRegistry.lastActiveIdentityId).toBeNull();
		expect(store.getState().appState.bootstrapped).toBe(true);
		expect(stored.pendingSourceDocs).toEqual([]);
		expect(fetchNip78EventMock).toHaveBeenCalledTimes(1);
	});

	it("stores the resolved source docs before registering the identity", async () => {
		const alice = localKey("alice");
		const docs = [{ source_id: "source-1", lpk: "aa" } as PendingSourceDoc];
		fetchLegacyRemoteSourcesMock.mockResolvedValue([
			{
				slice: "payTo",
				id: "source-1",
				lpk: "aa",
				relays: ["wss://relay.shock.network/"],
				keys: { privateKey: "11", publicKey: "22" },
			},
		]);

		await dispatch(createIdentity(alice.input));

		expect(fetchNip78EventMock).toHaveBeenCalledTimes(1);
		expect(fetchLegacyRemoteSourcesMock).toHaveBeenCalledTimes(1);
		expect(store.getState().identitiesRegistry.entities[alice.pubkey]?.pendingSourceDocs).toMatchObject(docs);
	});

	it("skips the legacy backup when a remote identity doc exists", async () => {
		const alice = localKey("alice");
		fetchNip78EventMock.mockResolvedValue("{\"doc\":true}");

		await dispatch(createIdentity(alice.input));

		expect(fetchLegacyRemoteSourcesMock).not.toHaveBeenCalled();
		expect(store.getState().identitiesRegistry.entities[alice.pubkey]?.pendingSourceDocs).toEqual([]);
	});

	it("does not register the identity when the source lookup throws", async () => {
		const alice = localKey("alice");
		fetchNip78EventMock.mockRejectedValue(new Error("relay down"));

		await expect(dispatch(createIdentity(alice.input))).rejects.toThrow(/relay down/);

		expect(store.getState().identitiesRegistry.entities[alice.pubkey]).toBeUndefined();
		expect(store.getState().appState.bootstrapped).toBe(false);
	});

	it("rejects a duplicate key and keeps the stored identity", async () => {
		const alice = localKey("alice");
		await dispatch(createIdentity(alice.input));
		const stored = store.getState().identitiesRegistry.entities[alice.pubkey];

		await expect(dispatch(createIdentity({ ...alice.input, label: "alice again" }))).rejects.toThrow(/already exists/);

		expect(store.getState().identitiesRegistry.entities[alice.pubkey]).toEqual(stored);
	});
});
