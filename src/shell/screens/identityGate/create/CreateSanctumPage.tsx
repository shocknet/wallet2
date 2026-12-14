import {
	IonButtons,
	IonContent,
	IonFooter,
	IonHeader,
	IonToolbar,
	useIonLoading,
} from "@ionic/react";
import { useRef, useState } from "react";
import { SanctumAuthWidget } from "@/Components/SanctumAuthWidget";
import { ShockwalletHero } from "@/Components/common/ui/ShockwalletHero";
import { DisclaimerFooter } from "@/Components/common/info/disclaimerFooter";
import { useEventCallback } from "@/Hooks/useEventCallback";
import { useToast } from "@/lib/contexts/useToast";
import { useAppDispatch } from "@/State/store/hooks";
import { createAndRequestIdentityLoad } from "@/shell/coordinator";
import { IdentityType } from "@/State/identitiesRegistry/types";
import { CircledBackButton } from "@/Layout2/CircledBackButton";


export function CreateSanctumPage() {
	const dispatch = useAppDispatch();
	const { showToast } = useToast();
	const [presentLoading, dismissLoading] = useIonLoading();
	const [widgetKey, setWidgetKey] = useState(0);
	const authHandledRef = useRef(false);

	const onError = useEventCallback((message: string) => {
		showToast({
			color: "danger",
			message,
		});
		setWidgetKey((prev) => prev + 1);
	});

	const onAuthenticated = useEventCallback(
		async (pubkey: string) => {
			if (authHandledRef.current) return;
			authHandledRef.current = true;
			try {
				await presentLoading({ message: "Creating profile…" });
				await dispatch(
					createAndRequestIdentityLoad({
						type: IdentityType.SANCTUM,
						label: "New Sanctum Identity",
						pubkey,
					}),
				);
			} catch (err: unknown) {
				authHandledRef.current = false;
				showToast({
					color: "danger",
					message:
						err instanceof Error
							? err.message
							: "Could not create Sanctum profile",
				});
				setWidgetKey((prev) => prev + 1);
			} finally {
				await dismissLoading();
			}
		},
	);

	return (
		<>
			<IonHeader className="ion-no-border">
				<IonToolbar>
					<IonButtons slot="start">
						<CircledBackButton />
					</IonButtons>
				</IonToolbar>
			</IonHeader>

			<IonContent className="ion-padding">
				<div className="min-h-full flex flex-col gap-10 justify-center items-center">
					<div className="w-full max-w-md flex flex-col items-center gap-6 pt-2">
						<ShockwalletHero />
						<p className="text-lg font-normal tracking-tight text-center text-secondary">
							Use Sanctum to access your money
						</p>
					</div>
					<SanctumAuthWidget
						key={widgetKey}
						onAuthenticated={onAuthenticated}
						onError={onError}
						className="w-full max-w-md"
					/>
				</div>
			</IonContent>

			<IonFooter className="ion-no-border">
				<DisclaimerFooter />
			</IonFooter>
		</>
	);
}
