import { useEffect, useId } from "react";
import { Browser } from "@capacitor/browser";
import { Device } from "@capacitor/device";
import { createSanctumDK, type LifecycleAdapter, type SanctumDK, type TokenDataAdapter, type TokensData } from "sanctum-sdk";
import { SANCTUM_URL, WALLET_URL } from "@/constants";
import { useEffectiveTheme } from "@/Hooks/useEffectiveTheme";
import { useEventCallback } from "@/Hooks/useEventCallback";
import { Capacitor } from "@capacitor/core";
import {
	adoptSanctumIdentitySdk,
	clearSanctumIdentitySdk,
} from "@/State/identitiesRegistry/helpers/sanctumIdentitySdkManager";
import { deleteSanctumTokens, writeSanctumTokens } from "@/State/identitiesRegistry/helpers/sanctumTokensStore";
import { App } from "@capacitor/app";

const DIFFERENT_PROFILE_MESSAGE = "This Sanctum account belongs to a different profile.";

function createProfileTokenAdapter(pubkey: string): {
	adapter: TokenDataAdapter;
	commit: () => Promise<void>;
} {
	let memory: TokensData | null = null;
	let committed = false;

	return {
		adapter: {
			getTokenData: () => memory,
			setTokenData: async (tokens) => {
				memory = tokens;
				if (committed) await writeSanctumTokens(pubkey, tokens);
			},
			clearTokenData: async () => {
				memory = null;
				if (committed) await deleteSanctumTokens(pubkey);
			},
		},
		commit: async () => {
			committed = true;
			if (memory) await writeSanctumTokens(pubkey, memory);
		},
	};
}

type SanctumAuthWidgetProps = {
	onTokensUpdated?: (tokensData: TokensData) => void | Promise<void>;
	profilePubkey?: string;
	onSessionReady?: () => void | Promise<void>;
	onError?: (message: string) => void;
	onBusy?: (busy: boolean) => void;
	className?: string;
};

export function SanctumAuthWidget({
	onTokensUpdated,
	profilePubkey,
	onSessionReady,
	onError,
	onBusy,
	className,
}: SanctumAuthWidgetProps) {
	const rawId = useId();
	const containerId = `sanctum-auth-widget-${rawId.replace(/:/g, "-")}`;
	const effectiveTheme = useEffectiveTheme();
	const handleTokensUpdated = useEventCallback(onTokensUpdated);
	const handleSessionReady = useEventCallback(onSessionReady);
	const handleError = useEventCallback(onError);
	const handleBusy = useEventCallback(onBusy);

	useEffect(() => {
		let memoryTokens: TokensData | null = null;
		let profileTokens: ReturnType<typeof createProfileTokenAdapter> | null = null;
		const tokenDataAdapter: TokenDataAdapter = profilePubkey
			? (profileTokens = createProfileTokenAdapter(profilePubkey)).adapter
			: {
				getTokenData: () => memoryTokens,
				setTokenData: (tokens) => {
					memoryTokens = tokens;
				},
				clearTokenData: () => {
					memoryTokens = null;
				},
			};

		const isNative = Capacitor.isNativePlatform();
		const sdk = createSanctumDK({
			url: SANCTUM_URL,
			returnTo: isNative ? WALLET_URL : undefined,
			lifecycleAdapter: isNative ? createNativeLifecycleAdapter() : undefined,
			tokenDataAdapter,
			getClientKey: async () => (await Device.getId()).identifier,
		});

		const handoff = { adopted: false, promoting: false };
		let cancelled = false;

		const unsubTokens = sdk.events.onTokensUpdated((tokensData) => {
			if (profilePubkey && profileTokens) {
				if (handoff.adopted || handoff.promoting) return;
				handoff.promoting = true;
				handleBusy?.(true);
				promoteProfileSdk(sdk, profilePubkey, profileTokens, handoff, () => cancelled)
					.then((ready) => {
						if (ready) return handleSessionReady?.();
					})
					.catch((error: unknown) => {
						handleError?.(
							error instanceof Error ? error.message : "Could not verify Sanctum session",
						);
					})
					.finally(() => {
						handoff.promoting = false;
						handleBusy?.(false);
					});
				return;
			}

			void handleTokensUpdated?.(tokensData);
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
			if (!handoff.adopted) {
				void sdk.destroy();
			}
		};
	}, [containerId, effectiveTheme, handleBusy, handleError, handleSessionReady, handleTokensUpdated, profilePubkey]);

	return (
		<div
			id={containerId}
			className={className}
		/>
	);
}

async function promoteProfileSdk(
	sdk: SanctumDK,
	profilePubkey: string,
	tokens: ReturnType<typeof createProfileTokenAdapter>,
	handoff: { adopted: boolean },
	isCancelled: () => boolean,
): Promise<boolean> {
	const remoteKey = await sdk.api.getPublicKey();
	if (isCancelled()) return false;
	if (remoteKey !== profilePubkey) {
		await sdk.session.clear();
		throw new Error(DIFFERENT_PROFILE_MESSAGE);
	}
	await tokens.commit();
	if (isCancelled()) {
		clearSanctumIdentitySdk(profilePubkey);
		return false;
	}
	adoptSanctumIdentitySdk(profilePubkey, sdk);
	handoff.adopted = true;
	return true;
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
