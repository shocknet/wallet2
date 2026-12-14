import { useEffect, useId } from "react";
import { Browser } from "@capacitor/browser";
import { createSanctumDK, type LifecycleAdapter } from "sanctum-sdk";
import { SANCTUM_URL, WALLET_URL } from "@/constants";
import { useEffectiveTheme } from "@/Hooks/useEffectiveTheme";
import { useEventCallback } from "@/Hooks/useEventCallback";
import { Capacitor } from "@capacitor/core";
import {
	DIFFERENT_PROFILE_MESSAGE,
	createTokenAdapter,
	installSignInSession,
} from "@/State/identitiesRegistry/helpers/sanctumSignIn";
import { store } from "@/State/store/store";
import { App } from "@capacitor/app";

type SanctumAuthWidgetProps = {
	/** Called after the sign-in is stored and its client is adopted. */
	onAuthenticated?: (pubkey: string) => void | Promise<void>;
	/** When set, this sign-in is a reauth for that profile. */
	profilePubkey?: string;
	onError?: (message: string) => void;
	onBusy?: (busy: boolean) => void;
	className?: string;
};

export function SanctumAuthWidget({
	onAuthenticated,
	profilePubkey,
	onError,
	onBusy,
	className,
}: SanctumAuthWidgetProps) {
	const rawId = useId();
	const containerId = `sanctum-auth-widget-${rawId.replace(/:/g, "-")}`;
	const effectiveTheme = useEffectiveTheme();
	const handleAuthenticated = useEventCallback(onAuthenticated);
	const handleError = useEventCallback(onError);
	const handleBusy = useEventCallback(onBusy);

	useEffect(() => {
		const signIn = createTokenAdapter();
		const isNative = Capacitor.isNativePlatform();
		const sdk = createSanctumDK({
			url: SANCTUM_URL,
			returnTo: isNative ? WALLET_URL : undefined,
			lifecycleAdapter: isNative ? createNativeLifecycleAdapter() : undefined,
			tokenDataAdapter: signIn.adapter,
		});

		const handoff = { adopted: false, promoting: false, keep: false };
		let cancelled = false;

		const unsubTokens = sdk.events.onTokensUpdated(() => {
			if (handoff.adopted || handoff.promoting) return;
			handoff.promoting = true;
			handoff.keep = true;
			handleBusy?.(true);
			void (async () => {
				try {
					const result = await installSignInSession({
						sdk,
						tokens: signIn,
						purpose: profilePubkey
							? { kind: "reauth", profilePubkey }
							: { kind: "create" },
						isKnownProfile: (pubkey) => Boolean(store.getState().identitiesRegistry.entities[pubkey]),
					});
					handoff.adopted = result.adopted;
					if (cancelled) return;
					if (result.status === "different-profile") {
						throw new Error(DIFFERENT_PROFILE_MESSAGE);
					}
					await handleAuthenticated?.(result.pubkey);
				} catch (error: unknown) {
					if (!handoff.adopted) {
						handoff.keep = false;
						void sdk.destroy();
					}
					if (!cancelled) {
						handleError?.(
							error instanceof Error ? error.message : "Could not verify Sanctum session",
						);
					}
				} finally {
					handoff.promoting = false;
					handleBusy?.(false);
				}
			})();
		});

		sdk.widget.mount({
			containerId,
			theme: effectiveTheme,
			openAuthWindow: (url) => {
				void Browser.open({ url });
				return null;
			},
			showLogoutButton: false,
		});

		return () => {
			cancelled = true;
			unsubTokens();
			sdk.widget.unmount();
			if (!handoff.keep && !handoff.adopted) {
				void sdk.destroy();
			}
		};
	}, [containerId, effectiveTheme, handleAuthenticated, handleBusy, handleError, profilePubkey]);

	return (
		<div
			id={containerId}
			className={className}
		/>
	);
}

function createNativeLifecycleAdapter(): LifecycleAdapter {
	return {
		subscribe(listener) {
			let active = true;
			const appHandle = App.addListener("appStateChange", ({ isActive }) => {
				if (!active) return;
				listener(isActive ? "foreground" : "background");
			});
			const browserHandle = Browser.addListener("browserFinished", () => {
				if (!active) return;
				listener("foreground");
			});

			return () => {
				active = false;
				void appHandle.then((handle) => handle.remove());
				void browserHandle.then((handle) => handle.remove());
			};
		},
	};
}
