import { nip19 } from "nostr-tools";

export function parseNprofile(nprofile: string) {
	const { type, data } = nip19.decode(nprofile)
	if (type !== "nprofile") {
		throw new Error("invalid bech32 this is not a nprofile")
	}
	const dataString = JSON.stringify(data);
	const dataBox = JSON.parse(dataString);

	return dataBox as nip19.ProfilePointer;
}
