import { useEffect, useRef, useState } from "react";
import { useHistory, useLocation } from "react-router-dom";
import { IonButton, IonIcon, IonInput, IonSpinner } from "@ionic/react";
import { alertCircleOutline, arrowUpOutline, keyOutline, serverOutline, trashOutline } from "ionicons/icons";
import { toast } from "react-toastify";
import Toast from "@/Components/Toast";
import { useAppDispatch, useAppSelector } from "@/State/store/hooks";
import {
	selectReceiveDisabledSourceIds,
	selectSourceViewById,
} from "@/State/scoped/backups/sources/selectors";
import { removeSource, unlockSourceWithInvite } from "@/State/scoped/backups/sources/thunks";
import { useAddSourceModal } from "@/Pages/Sources/AddSourceModal";
import { allowOverlayRoles, useOverlayCoordinator } from "@/overlay";

type WithdrawModalChoice =
	| { action: "withdraw" }
	| { action: "connect" }
	| { action: "unlocked" }
	| { action: "removed" };

function BootstrapWithdrawModal({
	sourceId,
	dismiss,
}: {
	sourceId: string;
	dismiss: (value: WithdrawModalChoice, role?: string) => void;
}) {
	const dispatch = useAppDispatch();
	const source = useAppSelector((state) => selectSourceViewById(state, sourceId));
	const [inviteCode, setInviteCode] = useState("");
	const [unlocking, setUnlocking] = useState(false);
	const [error, setError] = useState<string | null>(null);

	if (!source) {
		return null;
	}

	const balanceSats = Number(source.balanceSats) || 0;

	const handleUnlock = async () => {
		if (!inviteCode.trim() || unlocking) return;
		setUnlocking(true);
		setError(null);
		try {
			await dispatch(unlockSourceWithInvite({ sourceId, inviteCode }));
			toast.success(<Toast title="Unlocked" message="Receiving is now enabled on this account." />);
			dismiss({ action: "unlocked" }, "confirm");
		} catch (e: unknown) {
			const msg = e instanceof Error ? e.message : "Failed to redeem invite code";
			setError(msg);
		} finally {
			setUnlocking(false);
		}
	};

	const handleRemove = () => {
		dispatch(removeSource(sourceId));
		dismiss({ action: "removed" }, "confirm");
	};

	return (
		<div className="flex flex-col gap-5 p-6">
			<div className="flex flex-col items-center gap-2 text-center">
				<div className="flex h-12 w-12 items-center justify-center rounded-full bg-amber-500/15 text-amber-400">
					<IonIcon icon={alertCircleOutline} className="text-2xl" />
				</div>
				<h2 className="m-0 text-lg font-semibold text-primary">
					Bootstrap Pub is for cloud customer credits only
				</h2>
				<p className="m-0 text-sm text-muted">
					Receiving is disabled on this account. Withdraw your balance and connect to another Pub to keep receiving payments.
				</p>
			</div>

			<div className="flex items-center justify-between rounded-xl border border-[var(--app-border)] px-4 py-3">
				<span className="text-sm text-muted">
					{source.label || "Bootstrap Pub"} balance
				</span>
				<span className="text-base font-semibold text-primary">
					{balanceSats.toLocaleString()} sats
				</span>
			</div>

			<div className="flex flex-col gap-2">
				{balanceSats > 0 ? (
					<IonButton
						expand="block"
						onClick={() => dismiss({ action: "withdraw" }, "confirm")}
					>
						<IonIcon slot="start" icon={arrowUpOutline} />
						Withdraw funds
					</IonButton>
				) : (
					<IonButton
						expand="block"
						color="danger"
						onClick={handleRemove}
					>
						<IonIcon slot="start" icon={trashOutline} />
						Remove Bootstrap source
					</IonButton>
				)}

				<IonButton
					expand="block"
					fill="outline"
					onClick={() => dismiss({ action: "connect" }, "confirm")}
				>
					<IonIcon slot="start" icon={serverOutline} />
					Connect another Pub
				</IonButton>
			</div>

			<div className="border-t border-[var(--app-border)] pt-4">
				<p className="m-0 mb-2 text-xs font-medium text-muted">
					Have an invite code for this Pub?
				</p>
				<div className="flex items-center gap-2">
					<IonInput
						fill="outline"
						value={inviteCode}
						placeholder="nprofile1...:inv_… or invite code"
						disabled={unlocking}
						onIonInput={(e) => {
							setInviteCode(String(e.detail.value ?? ""));
							if (error) setError(null);
						}}
					/>
					<IonButton
						disabled={!inviteCode.trim() || unlocking}
						onClick={() => void handleUnlock()}
					>
						{unlocking ? (
							<IonSpinner name="crescent" />
						) : (
							<>
								<IonIcon slot="start" icon={keyOutline} />
								Unlock
							</>
						)}
					</IonButton>
				</div>
				{error && (
					<p className="m-0 mt-2 text-xs text-red-400">{error}</p>
				)}
			</div>
		</div>
	);
}

export function useBootstrapWithdrawModal() {
	const disabledIds = useAppSelector(selectReceiveDisabledSourceIds);
	const { tryPresent, occupied } = useOverlayCoordinator();
	const askAddSource = useAddSourceModal();
	const history = useHistory();
	const location = useLocation();
	const presentingRef = useRef(false);
	const pausedUntilHomeRef = useRef(false);

	const targetSourceId = disabledIds[0] ?? null;

	// If user clicked "Withdraw funds" or "Connect another Pub", don't re-pop on /send;
	// re-arm when they return to /home if the source is still receiveDisabled.
	useEffect(() => {
		if (location.pathname !== "/home") {
			pausedUntilHomeRef.current = false;
		}
	}, [location.pathname]);

	useEffect(() => {
		if (!targetSourceId) {
			pausedUntilHomeRef.current = false;
			return;
		}
		if (location.pathname === "/send") return;
		if (pausedUntilHomeRef.current) return;
		if (occupied || presentingRef.current) return;

		presentingRef.current = true;
		void tryPresent<WithdrawModalChoice>(
			(dismiss) => <BootstrapWithdrawModal sourceId={targetSourceId} dismiss={dismiss} />,
			{
				cssClass: "dialog-modal wallet-modal",
				backdropDismiss: false,
				keyboardClose: false,
				canDismiss: allowOverlayRoles("confirm"),
			},
		).then((outcome) => {
			presentingRef.current = false;
			if (outcome.status !== "dismissed") return;
			const action = outcome.value?.action;
			if (action === "withdraw") {
				history.push("/send");
			} else if (action === "connect") {
				pausedUntilHomeRef.current = true;
				void askAddSource();
			}
		});
	}, [askAddSource, history, location.pathname, occupied, targetSourceId, tryPresent]);
}
