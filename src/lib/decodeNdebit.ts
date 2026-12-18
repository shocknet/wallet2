import { decodeBech32, type DebitPointer } from "@shocknet/clink-sdk";

export function decodeNdebit(data: string): DebitPointer {
	const decoded = decodeBech32(data);
	if (decoded.type !== "ndebit") {
		throw new Error("Invalid ndebit");
	}
	return decoded.data;
}
