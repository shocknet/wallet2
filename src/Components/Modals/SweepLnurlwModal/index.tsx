import {
	IonButton,
	IonHeader,
	IonText,
	IonTitle,
	IonToolbar,
	useIonLoading,
} from "@ionic/react";
import { useCallback, useState } from "react";
import { useSourceSelection } from "@/Hooks/useSourceSelection";
import { useLiveSourceView } from "@/Hooks/useSourceView";
import { SourceSelectionView } from "@/Components/Source/SourceSelectionView";
import {
	allowOverlayRoles,
	useOverlayCoordinator,
	type Dismiss,
	type OverlayChoice,
	type OverlayOptions,
} from "@/overlay";
import { formatSatoshi, satoshi } from "@/lib/units";
import { InputClassification } from "@/lib/types/parse";
import type { SweepParsedInput } from "@/intents/types";
import { createNostrInvoice } from "@/Api/helpers";
import { requestLnurlWithdraw } from "@/lib/lnurl/withdraw";
import { claimSessionNdebit } from "@/lib/ndebit";
import { useToast } from "@/lib/contexts/useToast";


export type SweepLnurlwOptions = {
	parsed: SweepParsedInput;
};

type SweepLnurlwDialogProps = SweepLnurlwOptions & {
	dismiss: Dismiss<OverlayChoice>;
};

function sweepAmountSats(parsed: SweepParsedInput) {
	if (parsed.type === InputClassification.NDEBIT) {
		if (!parsed.ndebit.amount) {
			throw new Error("Session ndebit is missing amount");
		}
		return satoshi(parsed.ndebit.amount);
	}
	return parsed.max;
}

function SweepLnurlwDialog({ parsed, dismiss }: SweepLnurlwDialogProps) {
	const { sourceId, setOverrideSourceId } = useSourceSelection();
	const source = useLiveSourceView(sourceId);

	const { showToast } = useToast();
	const [presentLoading, dismissLoading] = useIonLoading();

	const [busy, setBusy] = useState(false);
	const isNdebit = parsed.type === InputClassification.NDEBIT;
	const amountSats = sweepAmountSats(parsed);

	const handleSweep = async () => {
		if (busy) return;
		setBusy(true);
		try {
			await presentLoading({ message: isNdebit ? "Claiming…" : "Sweeping…" });
			const parsedInvoice = await createNostrInvoice(
				{ pubkey: source.lpk, relays: source.relays },
				source.keys,
				amountSats,
			);
			if (parsed.type === InputClassification.NDEBIT) {
				await claimSessionNdebit(parsed.ndebit, source.keys, parsedInvoice.data);
			} else {
				await requestLnurlWithdraw({
					lnurl: parsed.data,
					invoice: parsedInvoice.data,
					amountSats,
					passedParams: parsed,
				});
			}
			dismiss({ role: "confirm" });
		} catch (err: unknown) {
			showToast({
				message: err instanceof Error ? err.message : "An error occured while sweeping",
				color: "danger",
			});
		} finally {
			await dismissLoading();
			setBusy(false);
		}
	};

	return (
		<>
			<IonHeader className="ion-no-border">
				<IonToolbar>
					<IonTitle>
						<IonText className="text-secondary text-lg text-weight-high">
							{isNdebit ? "Claim CLINK Debit" : "Sweep LNURL-W"}
						</IonText>
					</IonTitle>
				</IonToolbar>
			</IonHeader>

			<div className="ion-padding bg-[var(--app-surface)]">
				<IonText className="text-muted">
					Choose a source to {isNdebit ? "claim" : "sweep"} {formatSatoshi(amountSats)} sats to.
				</IonText>
				<div className="mt-4">
					<SourceSelectionView
						sourceId={source.sourceId}
						onSourceId={setOverrideSourceId}
						title={isNdebit ? "Claim into" : "Sweep into"}
						showTapToSwitch={false}
						nested
						className="[--background:var(--app-surface-muted)]"
					/>
				</div>
				<div className="mt-12 flex justify-end gap-2">
					<IonButton
						color="medium"
						disabled={busy}
						onClick={() => dismiss({ role: "cancel" })}
					>
						Cancel
					</IonButton>
					<IonButton
						color="primary"
						disabled={busy}
						onClick={() => void handleSweep()}
					>
						{isNdebit ? "Claim" : "Sweep"}
					</IonButton>
				</div>
			</div>
		</>
	);
}

const sweepOverlay: OverlayOptions = {
	cssClass: "dialog-modal wallet-modal",
	backdropDismiss: false,
	keyboardClose: false,
	canDismiss: allowOverlayRoles("confirm", "cancel"),
};

export function useSweepLnurlwModal() {
	const { tryPresent } = useOverlayCoordinator();

	return useCallback((parsed: SweepParsedInput) => {
		return tryPresent<OverlayChoice>(
			(dismiss) => <SweepLnurlwDialog parsed={parsed} dismiss={dismiss} />,
			sweepOverlay,
		);
	}, [tryPresent]);
}
