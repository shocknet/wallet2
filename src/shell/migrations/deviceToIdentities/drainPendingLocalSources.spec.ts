import { bytesToHex } from "@noble/hashes/utils";
import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IdentityType } from "@/State/identitiesRegistry/types";
import { docsSelectors, metadataSelectors } from "@/State/scoped/backups/sources/slice";
import type { ScopedRuntimeIdentity } from "@/shell/types";
import { makeTestStore } from "@tests/support/testStore";
import { drainPendingDeviceToIdentitiesLocalSources } from "./drainPendingLocalSources";
import { DEVICE_TO_IDENTITIES_PENDING_LOCAL_SOURCES_KEY } from "./pendingLocalSourcesJournal";

const { storage } = vi.hoisted(() => ({
	storage: new Map<string, string>(),
}));

vi.mock("@/storage/redux-persist-ionic-storage-adapter", () => ({
	default: {
		getItem: async (key: string) => storage.get(key) ?? null,
		setItem: async (key: string, value: string) => {
			storage.set(key, value);
		},
		removeItem: async (key: string) => {
			storage.delete(key);
		},
		keys: async () => [...storage.keys()],
	},
}));

function keyPair() {
	const secret = generateSecretKey();
	return {
		privateKey: bytesToHex(secret),
		publicKey: getPublicKey(secret),
	};
}

const lightningPub = keyPair();
const sourceKeys = keyPair();
const identityKeys = keyPair();
const sourceId = `${lightningPub.publicKey}-${sourceKeys.publicKey}`;
const relay = "wss://relay.shock.network";

const runtime: ScopedRuntimeIdentity = {
	type: IdentityType.LOCAL_KEY,
	pubkey: identityKeys.publicKey,
	privateKey: identityKeys.privateKey,
	relays: [relay],
	unlockedAtMs: 1,
};

function journal(entries: unknown[]) {
	storage.set(
		DEVICE_TO_IDENTITIES_PENDING_LOCAL_SOURCES_KEY,
		JSON.stringify(entries),
	);
}

const payEntry = {
	slice: "payTo",
	id: sourceId,
	pasteField: nip19.nprofileEncode({
		pubkey: lightningPub.publicKey,
		relays: [relay],
	}),
	label: "pay label",
	keys: sourceKeys,
	vanityName: "node",
	bridgeUrl: "https://bridge.shock.network",
	isNdebitDiscoverable: true,
};

const spendEntry = {
	slice: "spendFrom",
	id: sourceId,
	pasteField: payEntry.pasteField,
	label: "spend label",
	keys: sourceKeys,
	adminToken: "token",
};

beforeEach(() => {
	storage.clear();
	localStorage.clear();
});

describe("drainPendingDeviceToIdentitiesLocalSources", () => {
	it("applies a journal onto the open identity and then clears it", async () => {
		journal([spendEntry, payEntry]);
		localStorage.setItem("payTo", "leftover");
		const { store } = makeTestStore({
			scoped: { runtimeIdentity: runtime },
		});

		await store.dispatch(drainPendingDeviceToIdentitiesLocalSources());

		const state = store.getState();
		const doc = docsSelectors.selectById(state, sourceId);
		expect(doc?.draft.source_id).toBe(sourceId);
		expect(doc?.draft.lpk).toBe(lightningPub.publicKey);
		expect(doc?.draft.keys).toEqual(sourceKeys);
		expect(doc?.draft.label.value).toBe("pay label");
		expect(doc?.draft.admin_token.value).toBe("token");
		expect(doc?.draft.bridgeUrl.value).toBe("https://bridge.shock.network/");
		expect(metadataSelectors.selectById(state, sourceId)?.vanityName).toBe("node");
		expect(storage.has(DEVICE_TO_IDENTITIES_PENDING_LOCAL_SOURCES_KEY)).toBe(false);
		expect(localStorage.getItem("payTo")).toBe("leftover");
	});

	it("does not add a source the identity already has", async () => {
		journal([spendEntry]);
		const { store } = makeTestStore({
			scoped: { runtimeIdentity: runtime },
		});
		await store.dispatch(drainPendingDeviceToIdentitiesLocalSources());
		const createdAt = docsSelectors.selectById(store.getState(), sourceId)?.draft.created_at;

		journal([spendEntry]);
		await store.dispatch(drainPendingDeviceToIdentitiesLocalSources());

		expect(docsSelectors.selectIds(store.getState())).toEqual([sourceId]);
		expect(docsSelectors.selectById(store.getState(), sourceId)?.draft.created_at).toBe(createdAt);
		expect(storage.has(DEVICE_TO_IDENTITIES_PENDING_LOCAL_SOURCES_KEY)).toBe(false);
	});

	it("leaves the journal in place when no identity is open", async () => {
		journal([spendEntry]);
		localStorage.setItem("payTo", "leftover");
		const { store } = makeTestStore();

		await store.dispatch(drainPendingDeviceToIdentitiesLocalSources());

		expect(docsSelectors.selectTotal(store.getState())).toBe(0);
		expect(storage.has(DEVICE_TO_IDENTITIES_PENDING_LOCAL_SOURCES_KEY)).toBe(true);
		expect(localStorage.getItem("payTo")).toBe("leftover");
	});

	it("leaves a journal it cannot read", async () => {
		storage.set(DEVICE_TO_IDENTITIES_PENDING_LOCAL_SOURCES_KEY, "not-json");
		const { store } = makeTestStore({
			scoped: { runtimeIdentity: runtime },
		});

		await store.dispatch(drainPendingDeviceToIdentitiesLocalSources());

		expect(storage.get(DEVICE_TO_IDENTITIES_PENDING_LOCAL_SOURCES_KEY)).toBe("not-json");
		expect(docsSelectors.selectTotal(store.getState())).toBe(0);
	});

	it("leaves the journal in place when a source cannot be decoded", async () => {
		journal([{ ...spendEntry, pasteField: "nprofile1notasource" }]);
		const { store } = makeTestStore({
			scoped: { runtimeIdentity: runtime },
		});

		await expect(
			store.dispatch(drainPendingDeviceToIdentitiesLocalSources()),
		).rejects.toThrow();
		expect(storage.has(DEVICE_TO_IDENTITIES_PENDING_LOCAL_SOURCES_KEY)).toBe(true);
		expect(docsSelectors.selectTotal(store.getState())).toBe(0);
	});
});
