import { createSanctumDK, type SanctumDK, type TokenDataAdapter } from "sanctum-sdk";
import { SANCTUM_URL } from "@/constants";



const sanctumSdksByPubkey = new Map<string, SanctumDK>();

export function getOrCreateSanctumIdentitySdk(args: {
	pubkey: string;
	tokenDataAdapter: TokenDataAdapter;
}): SanctumDK {
	const existing = sanctumSdksByPubkey.get(args.pubkey);
	if (existing) return existing;

	const sdk = createSanctumDK({
		url: SANCTUM_URL,
		tokenDataAdapter: args.tokenDataAdapter,
	});

	sanctumSdksByPubkey.set(args.pubkey, sdk);
	return sdk;
}

export function getSanctumIdentitySdk(pubkey: string): SanctumDK | null {
	return sanctumSdksByPubkey.get(pubkey) ?? null;
}

export function adoptSanctumIdentitySdk(pubkey: string, sdk: SanctumDK): void {
	const existing = sanctumSdksByPubkey.get(pubkey);
	if (existing === sdk) return;
	if (existing) {
		void existing.destroy();
	}
	sanctumSdksByPubkey.set(pubkey, sdk);
}

export function clearSanctumIdentitySdk(pubkey: string, keep?: SanctumDK): void {
	const existing = sanctumSdksByPubkey.get(pubkey);
	if (!existing || existing === keep) return;

	void existing.destroy();
	sanctumSdksByPubkey.delete(pubkey);
}
