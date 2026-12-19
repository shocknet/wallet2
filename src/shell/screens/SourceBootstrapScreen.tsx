import {
	IonPage,
	IonContent,
	IonButton,
	IonFooter,
	IonIcon,
} from "@ionic/react";
import { Capacitor } from "@capacitor/core";
import { Browser } from "@capacitor/browser";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { openOutline, serverOutline, swapHorizontalOutline, walletOutline } from "ionicons/icons";
import cn from "clsx";
import { useAppDispatch, useAppSelector } from "@/State/store/hooks";
import { useAddSourceIntentModal } from "@/Pages/Sources/AddSourceModal";
import { selectIdentityCount, selectPendingIntent } from "@/shell/selectors";
import { shellActions } from "@/shell/slice";
import { isAddSourceIntent } from "@/intents/types";
import { isDismissed, useOverlayCoordinator } from "@/overlay";
import { useSwitchProfileModal } from "@/Components/User/SwitchProfileSheet";
import { DisclaimerFooter } from "@/Components/common/info/disclaimerFooter";
import { ScreenIntro } from "@/Components/common/ui/ScreenIntro";

const VPS_PARTNER_URL = "https://my.racknerd.com/aff.php?aff=23087&pid=954";

function PlugIcon() {
	return (
		<img
			className="w-16 h-16"
			src="/icons/plug.png"
			alt=""
		/>
	);
}

export default function SourceBootstrapScreen() {
	const dispatch = useAppDispatch();
	const [connectionSelected, setConnectionSelected] = useState(false);
	const askAddSource = useAddSourceIntentModal();
	const showSwitchProfile = useSwitchProfileModal();
	const identityCount = useAppSelector(selectIdentityCount);
	const { occupied } = useOverlayCoordinator();
	const pendingIntent = useAppSelector(selectPendingIntent);
	const presentingIdRef = useRef<string | null>(null);

	useEffect(() => {
		if (!pendingIntent || !isAddSourceIntent(pendingIntent)) return;
		if (occupied) return;
		if (presentingIdRef.current === pendingIntent.id) return;
		presentingIdRef.current = pendingIntent.id;
		const { id } = pendingIntent;
		void askAddSource({
			initialNprofile: pendingIntent.nprofile,
			integrationData: pendingIntent.integrationData,
			invitationToken: pendingIntent.invitationToken,
			fromInviteUrl: pendingIntent.fromUrl,
		}).then((outcome) => {
			if (presentingIdRef.current === id) {
				presentingIdRef.current = null;
			}
			if (!isDismissed(outcome)) return;
			dispatch(shellActions.pendingIntentCleared({ id }));
		});
	}, [askAddSource, dispatch, occupied, pendingIntent]);

	const isIos = Capacitor.getPlatform() === "ios";

	return (
		<IonPage className="ion-page-width">
			<IonContent className="ion-padding ion-content-no-header">
				<div className="min-h-full flex flex-col gap-10 justify-center items-center w-full max-w-md mx-auto">
					<ScreenIntro
						icon={walletOutline}
						title="Add a funding source"
						description="Choose how this profile connects to Lightning so you can send and receive."
						className="mb-0"
					/>

					<div className="w-full flex flex-col gap-4">
						{isIos ? (
							<FundingOptionCard
								title="Self-host"
								description="Need a node? Visit lightning.pub to install Lightning.Pub on your own server."
								icon={<IonIcon icon={serverOutline} aria-hidden="true" className="size-16 text-[var(--ion-color-primary)]" />}
							/>
						) : (
							<FundingOptionCard
								external
								title="VPS"
								description="Install Lightning.Pub in one command with our VPS partner."
								onSelect={() => void Browser.open({ url: VPS_PARTNER_URL })}
								icon={<IonIcon icon={serverOutline} aria-hidden="true" className="size-16 text-[var(--ion-color-primary)]" />}
							/>
						)}

						<FundingOptionCard
							selected={connectionSelected}
							title="Node connection"
							description="Enter a connection string (nprofile) to connect to a remote node over Nostr."
							onSelect={() => setConnectionSelected(true)}
							icon={
								<div
									style={{
										filter:
											connectionSelected
												? "brightness(0) invert(1)"
												: "invert(59%) sepia(57%) saturate(2064%) hue-rotate(166deg) brightness(96%) contrast(87%)",
									}}
								>
									<PlugIcon />
								</div>
							}
						/>

						<div className="mx-auto flex w-[70%] flex-col items-center gap-2 pt-2">
							<IonButton
								className="pill-button w-full"
								expand="full"
								size="large"
								shape="round"
								disabled={!connectionSelected}
								onClick={() => void askAddSource({})}
							>
								Connect
							</IonButton>
							{identityCount > 1 && (
								<IonButton
									fill="clear"
									size="small"
									className="normal-case [--color:var(--app-text-secondary)]"
									onClick={() => void showSwitchProfile({ allowCreate: false })}
								>
									<IonIcon slot="start" icon={swapHorizontalOutline} />
									Switch account
								</IonButton>
							)}
						</div>
					</div>
				</div>
			</IonContent>

			<IonFooter className="ion-no-border">
				<DisclaimerFooter />
			</IonFooter>
		</IonPage>
	);
}

function FundingOptionCard({
	selected = false,
	external = false,
	title,
	description,
	icon,
	onSelect,
}: {
	selected?: boolean;
	external?: boolean;
	title: string;
	description: string;
	icon: ReactNode;
	onSelect?: () => void;
}) {
	const cardClassName = cn(
		"rounded-2xl p-6 text-left transition-all duration-200",
		selected
			? "bg-[var(--ion-color-secondary)] shadow-[var(--wallet-box-shadow)]"
			: "bg-[var(--app-surface)] shadow-[var(--wallet-box-shadow)]",
		onSelect && !selected && "hover:brightness-[1.03]",
	);
	const body = (
		<div className="flex justify-between items-center gap-4">
			<div className="flex-1 min-w-0">
				<h2
					className={cn(
						"flex flex-wrap items-center gap-2 text-2xl font-bold m-0 mb-2",
						selected ? "text-white" : "text-primary",
					)}
				>
					{title}
					{external && (
						<IonIcon icon={openOutline} aria-hidden="true" className="size-5 text-muted" />
					)}
				</h2>
				<p
					className={cn(
						"text-base m-0 leading-snug",
						selected ? "text-white/85" : "text-muted",
					)}
				>
					{description}
				</p>
			</div>
			<div className="flex-shrink-0">{icon}</div>
		</div>
	);

	if (!onSelect) {
		return <div className={cardClassName}>{body}</div>;
	}

	return (
		<button
			type="button"
			aria-pressed={external ? undefined : selected}
			className={cardClassName}
			onClick={onSelect}
		>
			{body}
		</button>
	);
}
