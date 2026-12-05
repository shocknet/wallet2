import dLogger from "@/Api/helpers/debugLog";
import { clearLegacyDeviceStorage } from "@/shell/migrations/deviceToIdentities";
import { isLegacyBeaconsStorageKey } from "@/State/scoped/beacons/slice";
import { persistor, type AppThunk } from "@/State/store/store";
import IonicStorageAdapter from "@/storage/redux-persist-ionic-storage-adapter";

const obsoleteScopedPersistStorageKeys = [
	isLegacyBeaconsStorageKey,
];

async function removeObsoleteScopedPersist(): Promise<void> {
	const keys = await IonicStorageAdapter.keys();
	const stale = keys.filter((key) =>
		obsoleteScopedPersistStorageKeys.some((matches) => matches(key)),
	);
	await Promise.all(stale.map((key) => IonicStorageAdapter.removeItem(key)));
}

async function removeLegacyDeviceStorage(): Promise<void> {
	await persistor.flush().catch(() => { });
	clearLegacyDeviceStorage();
}

const maintenanceTasks = [
	{ name: "obsolete-scoped-persist", run: removeObsoleteScopedPersist },
	{ name: "legacy-device-storage", run: removeLegacyDeviceStorage },
];

export const runMaintenanceMigration = (): AppThunk<Promise<void>> => async () => {
	for (const task of maintenanceTasks) {
		try {
			await task.run();
		} catch (error) {
			dLogger.withContext({ procedure: "maintenance-migration" }).error(
				"task-failed",
				{ error, data: { task: task.name } },
			);
		}
	}
};
