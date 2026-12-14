import type { SecureIdentitiesRepairAction } from "./errors";

export function secureIdentitiesRepairLabel(
	action: SecureIdentitiesRepairAction,
): string {
	switch (action) {
		case "retry":
			return "Try again";
		case "drop":
			return "Remove this profile and continue";
	}
}
