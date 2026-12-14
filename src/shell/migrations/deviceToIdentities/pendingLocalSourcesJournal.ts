import IonicStorageAdapter from "@/storage/redux-persist-ionic-storage-adapter";

export const DEVICE_TO_IDENTITIES_PENDING_LOCAL_SOURCES_KEY =
	"__device_to_identities_pending_local_sources_v1__";

export type PendingLocalSource = {
	slice: "payTo" | "spendFrom";
	id: string;
	pasteField: string;
	label?: string;
	keys: { privateKey: string; publicKey: string };
	vanityName?: string;
	bridgeUrl?: string;
	isNdebitDiscoverable?: boolean;
	adminToken?: string;
};

export async function readPendingLocalSourcesJournal(): Promise<PendingLocalSource[]> {
	const raw = await IonicStorageAdapter.getItem(
		DEVICE_TO_IDENTITIES_PENDING_LOCAL_SOURCES_KEY,
	);
	if (!raw) {
		return [];
	}

	try {
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed : [];
	} catch {
		return [];
	}
}

export async function clearPendingLocalSourcesJournal(): Promise<void> {
	await IonicStorageAdapter.removeItem(
		DEVICE_TO_IDENTITIES_PENDING_LOCAL_SOURCES_KEY,
	);
}
