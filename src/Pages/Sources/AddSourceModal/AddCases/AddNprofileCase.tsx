import { IonButton, useIonLoading } from "@ionic/react";
import { addNprofileSource } from "@/State/scoped/backups/sources/thunks";
import { useBeaconDiscovery } from "@/Hooks/useBeaconDiscovery";
import { useToast } from "@/lib/contexts/useToast";
import { useAppDispatch } from "@/State/store/hooks";
import { getEnrollBlockReason } from "../common/enrollGate";
import { NodeCard } from "../common/NodeCard";
import type { AddSourceCaseProps } from "../types";

export const addNprofileTitle = "Add source";

export function AddNprofileCase({ parsed, dismiss }: AddSourceCaseProps) {
	const dispatch = useAppDispatch();
	const { showToast } = useToast();
	const [presentLoading, dismissLoading] = useIonLoading();
	const beacon = useBeaconDiscovery(parsed);
	const blockedReason = getEnrollBlockReason(beacon.enrollState);

	const handleAdd = async () => {
		if (blockedReason) return;
		try {
			await presentLoading({ message: "Connecting…" });
			dispatch(addNprofileSource({
				lpk: parsed.pubkey,
				relays: parsed.relays,
			}));
			showToast({ color: "success", message: "Source added" });
			dismiss({ role: "confirm" });
		} catch (err: unknown) {
			showToast({
				color: "danger",
				message: err instanceof Error ? err.message : "Failed to add pub source",
			});
			dismiss({ role: "cancel" });
		} finally {
			await dismissLoading();
		}
	};

	return (
		<div className="flex flex-col gap-2">
			<NodeCard parsed={parsed} beacon={beacon} />
			{blockedReason ? (
				<p className="m-0 text-sm text-muted">{blockedReason}</p>
			) : null}
			<div className="mt-12 flex justify-end gap-2">
				<IonButton color="medium" onClick={() => dismiss({ role: "cancel" })}>
					Cancel
				</IonButton>
				<IonButton color="primary" disabled={Boolean(blockedReason)} onClick={handleAdd}>
					{addNprofileTitle}
				</IonButton>
			</div>
		</div>
	);
}
