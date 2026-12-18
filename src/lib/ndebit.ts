import { Buffer } from "buffer";
import { ClinkSDK, newNdebitPaymentRequest, type DebitPointer } from "@shocknet/clink-sdk";
import type { NostrKeyPair } from "@/Api/nostrHandler";

export async function claimSessionNdebit(
	ndebit: DebitPointer,
	keys: NostrKeyPair,
	invoice: string,
): Promise<void> {
	if (!ndebit.k1 || !ndebit.amount) {
		throw new Error("Session ndebit requires k1 and amount");
	}
	const sdk = new ClinkSDK({
		privateKey: new Uint8Array(Buffer.from(keys.privateKey, "hex")),
		relays: [ndebit.relay],
		toPubKey: ndebit.pubkey,
	});
	try {
		const req = newNdebitPaymentRequest(
			invoice,
			ndebit.amount,
			ndebit.pointer,
			ndebit.k1,
		);
		const res = await sdk.Ndebit(req);
		if (res.res === "GFY") {
			throw new Error(res.error);
		}
	} finally {
		sdk.Stop();
	}
}
