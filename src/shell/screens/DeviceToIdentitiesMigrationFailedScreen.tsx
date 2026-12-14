import { useState } from "react";
import { useAppDispatch } from "@/State/store/hooks";
import { repairDeviceToIdentitiesMigration } from "../coordinator";
import {
	deviceToIdentitiesRepairLabel,
	legacyBackupSelectsSanctumOrExtension,
	type DeviceToIdentitiesMigrationFailure,
	type DeviceToIdentitiesRepairAction,
} from "../migrations/deviceToIdentities";
import { ShellFailureLayout } from "./ShellFailureLayout";

export function DeviceToIdentitiesMigrationFailedScreen({
	failure,
}: {
	failure: DeviceToIdentitiesMigrationFailure;
}) {
	const dispatch = useAppDispatch();
	const [busyAction, setBusyAction] =
		useState<DeviceToIdentitiesRepairAction | null>(null);

	async function handleRepair(action: DeviceToIdentitiesRepairAction) {
		if (busyAction) {
			return;
		}

		setBusyAction(action);

		try {
			await dispatch(
				repairDeviceToIdentitiesMigration(failure, action),
			);
		} finally {
			setBusyAction(null);
		}
	}

	const repairActions: DeviceToIdentitiesRepairAction[] = legacyBackupSelectsSanctumOrExtension()
		? ["retry", "continue-with-local-sources"]
		: ["retry"];

	return (
		<ShellFailureLayout
			title={failure.title}
			message={failure.message}
			detail={failure.detail}
			actions={repairActions.map((action) => ({
				key: action,
				label: deviceToIdentitiesRepairLabel(action),
				primary: action === "retry",
				disabled: busyAction !== null,
				busy: busyAction === action,
				onClick: () => void handleRepair(action),
			}))}
		/>
	);
}
