import type { DeviceToIdentitiesRepairAction } from "./errors";

export function deviceToIdentitiesRepairLabel(
	action: DeviceToIdentitiesRepairAction,
): string {
	switch (action) {
		case "retry":
			return "Try again";
		case "continue-with-local-sources":
			return "Continue with local sources";
	}
}
