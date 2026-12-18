import {
	useEffect,
	useReducer,
	useRef,
	useState,
} from "react";
import { useHistory } from "react-router-dom";
import {
	IonButton,
	IonContent,
	IonHeader,
	IonIcon,
	IonInput,
	IonLabel,
	IonPage,
	IonSegment,
	IonSegmentButton,
	IonSpinner,
	IonToolbar,
} from "@ionic/react";
import {
	alertCircleOutline,
	arrowUpOutline,
	atCircleOutline,
	flashOutline,
	keyOutline,
	logoBitcoin,
} from "ionicons/icons";
import { toast } from "react-toastify";
import Toast from "@/Components/Toast";
import { useAppDispatch } from "@/State/store/hooks";
import { unlockSourceWithInvite } from "@/State/scoped/backups/sources/thunks";
import { SourceSelectionView } from "@/Components/Source/SourceSelectionView";
import { SourceReachabilityHint } from "@/Components/Source/SourceReachabilityHint";
import StackPageToolbar from "@/Layout2/StackPageToolbar";
import { useSourceSelection } from "@/Hooks/useSourceSelection";
import { useLiveSourceView } from "@/Hooks/useSourceView";
import { ChainPane } from "./ChainPane";
import { InvoicePane, type InvoicePaneHandle } from "./InvoicePane";
import { LnAddressPane } from "./LnAddressPane";
import { NofferPane } from "./NofferPane";
import "./receiveMethodTabs.css";
import {
	fetchRemotePayloads,
	RECEIVE_TAB_ORDER,
	type ReceiveMethodId,
} from "./helpers";
import {
	createInitialReceiveMethodsState,
	receiveMethodsReducer,
	type ReceiveHave,
} from "./receiveMethodsReducer";

type ReceiveSegment =
	| { method: "invoice"; label: string }
	| { method: "ln-address"; value: string; label: string }
	| { method: "chain"; value: string; label: string }
	| { method: "noffer"; value: string; label: string };

function receiveSegment(
	method: ReceiveMethodId,
	have: ReceiveHave,
	canReceiveLightning: boolean,
): ReceiveSegment | null {
	if (!canReceiveLightning && method !== "chain") {
		return null;
	}
	switch (method) {
		case "ln-address":
			return have.lnAddress ? { method, value: have.lnAddress, label: "LN address" } : null;
		case "noffer":
			return have.noffer ? { method, value: have.noffer, label: "Noffer" } : null;
		case "chain":
			return have.chain ? { method, value: have.chain, label: "Chain" } : null;
		case "invoice":
			return { method, label: "Invoice" };
	}
}

function methodIcon(id: ReceiveMethodId): string {
	switch (id) {
		case "ln-address":
			return atCircleOutline;
		case "chain":
			return logoBitcoin;
		case "noffer":
			return "nostr";
		case "invoice":
			return flashOutline;
	}
}

export default function Receive() {
	const { sourceId, setOverrideSourceId } = useSourceSelection();

	return (
		<IonPage className="ion-page-width">
			<IonHeader className="ion-no-border">
				<StackPageToolbar title="Receive" />
				<IonToolbar>
					<div className="mx-auto flex w-full max-w-md flex-col gap-2 px-5 md:px-0">
						<SourceSelectionView
							sourceId={sourceId}
							onSourceId={setOverrideSourceId}
							title="Receive into"
							showTapToSwitch={false}
						/>
						<SourceReachabilityHint sourceId={sourceId} />
					</div>
				</IonToolbar>
			</IonHeader>
			<ReceiveSource key={sourceId} sourceId={sourceId} />
		</IonPage>
	);
}

function ReceiveDisabledPane({
	sourceId,
	balanceSats,
}: {
	sourceId: string;
	balanceSats: number;
}) {
	const dispatch = useAppDispatch();
	const history = useHistory();
	const [inviteCode, setInviteCode] = useState("");
	const [unlocking, setUnlocking] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const handleUnlock = async () => {
		if (!inviteCode.trim() || unlocking) return;
		setUnlocking(true);
		setError(null);
		try {
			await dispatch(unlockSourceWithInvite({ sourceId, inviteCode }));
			toast.success(<Toast title="Unlocked" message="Receiving is now enabled on this account." />);
		} catch (e: unknown) {
			setError(e instanceof Error ? e.message : "Failed to redeem invite code");
		} finally {
			setUnlocking(false);
		}
	};

	return (
		<IonContent className="ion-padding">
			<div className="mx-auto flex max-w-md flex-col gap-5 pt-8 text-center">
				<div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-amber-500/15 text-amber-400">
					<IonIcon icon={alertCircleOutline} className="text-2xl" />
				</div>
				<p className="m-0 text-sm text-primary">
					Receiving is disabled on this account. Withdraw your balance or enter an invite code to unlock.
				</p>
				{balanceSats > 0 && (
					<IonButton expand="block" onClick={() => history.push("/send")}>
						<IonIcon slot="start" icon={arrowUpOutline} />
						Withdraw funds ({balanceSats.toLocaleString()} sats)
					</IonButton>
				)}
				<div className="flex flex-col gap-2 text-left">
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
					{error && <p className="m-0 text-xs text-red-400">{error}</p>}
				</div>
			</div>
		</IonContent>
	);
}

function ReceiveSource({ sourceId }: { sourceId: string }) {
	const source = useLiveSourceView(sourceId);
	const invoicePaneRef = useRef<InvoicePaneHandle>(null);
	const [state, dispatch] = useReducer(
		receiveMethodsReducer,
		source,
		createInitialReceiveMethodsState,
	);
	const { have, canReceiveLightning, selection } = state;

	useEffect(() => {
		if (source.receiveDisabled) return;
		fetchRemotePayloads(source, (patch) => {
			dispatch({ type: "patch", patch });
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [source.sourceId, source.receiveDisabled]);

	useEffect(() => {
		dispatch({ type: "setCanReceiveLightning", canReceiveLightning: source.canReceiveLightning });
	}, [source.canReceiveLightning]);

	const metaNoffer = source.noffer?.trim();
	const vanityName = source.vanityName?.trim();

	useEffect(() => {
		if (!metaNoffer && !vanityName) return;
		dispatch({ type: "patch", patch: { noffer: metaNoffer, lnAddress: vanityName } });
	}, [metaNoffer, vanityName]);

	if (source.receiveDisabled) {
		return <ReceiveDisabledPane sourceId={source.sourceId} balanceSats={Number(source.balanceSats) || 0} />;
	}

	const segmentOptions = RECEIVE_TAB_ORDER
		.map((method) => receiveSegment(method, have, canReceiveLightning))
		.filter((segment): segment is ReceiveSegment => segment !== null);

	const selectMethod = (next: ReceiveMethodId) => {
		dispatch({ type: "selectMethod", method: next });
	};

	// Focus on tap. Dragging the segment also fires ionChange, and focusing mid-gesture pops the keyboard.
	const openInvoice = () => {
		const wasOnInvoice = selection === "invoice";
		selectMethod("invoice");
		if (wasOnInvoice) return;
		requestAnimationFrame(() => {
			invoicePaneRef.current?.focusAmount();
		});
	};

	const methodsKey = segmentOptions.map((m) => m.method).join(",");
	const selected = segmentOptions.find((m) => m.method === selection);

	return (
		<IonContent className="ion-padding">
			<div className="flex h-full min-h-0 flex-col gap-4">
				{segmentOptions.length > 0 ? (
					<div className="mx-auto w-full max-w-lg overflow-hidden rounded-xl wallet-box-shadow">
						<IonSegment
							key={methodsKey}
							mode="ios"
							value={selection}
							className="receive-method-tabs"
							onIonChange={(ev) => {
								const value = ev.detail.value;
								if (
									typeof value !== "string" ||
									!segmentOptions.some((m) => m.method === value)
								) {
									return;
								}
								selectMethod(value as ReceiveMethodId);
							}}
						>
							{segmentOptions.map((m) => (
								<IonSegmentButton
									key={m.method}
									mode="ios"
									value={m.method}
									layout="icon-top"
									onClick={m.method === "invoice" ? openInvoice : undefined}
								>
									<IonIcon icon={methodIcon(m.method)} aria-hidden />
									<IonLabel>{m.label}</IonLabel>
								</IonSegmentButton>
							))}
						</IonSegment>
					</div>
				) : null}
				<div className="min-h-0 flex-1">
					{!canReceiveLightning ? (
						have.chain ? (
							<div className="flex flex-col items-center gap-3">
								<ChainPane value={have.chain} />
								<p className="m-0 max-w-md px-4 text-center text-sm text-muted">
									This Pub has no Lightning channels yet. Receive on-chain first.
								</p>
							</div>
						) : (
							<div className="flex h-40 items-center justify-center">
								<IonSpinner name="crescent" />
							</div>
						)
					) : selected?.method === "ln-address" ? (
						<LnAddressPane value={selected.value} />
					) : selected?.method === "chain" ? (
						<ChainPane value={selected.value} />
					) : selected?.method === "noffer" ? (
						<NofferPane value={selected.value} />
					) : selected?.method === "invoice" ? (
						<InvoicePane ref={invoicePaneRef} source={source} />
					) : null}
				</div>
				{
					canReceiveLightning && selection !== "invoice" && (
						<div className="mx-auto w-full max-w-md">

							<IonButton
								expand="block"
								color="primary"
								size="large"
								className="[--border-radius:12px]"
								onClick={openInvoice}
							>
								Create invoice
							</IonButton>
						</div>
					)
				}
			</div>
		</IonContent>

	);
}
