import { getNip78Event, newSourceDocEvent, newNip78Event, publishNostrEvent, subToNip78DocEvents } from "@/Api/nostrHandler"
import { IdentityNostrApi } from "./identityNostrApi"
import { Filter } from "nostr-tools"

export async function fetchNip78Event(ext: IdentityNostrApi, dTag: string): Promise<string> {

	const pubkey = await ext.getPublicKey()
	const relays = await ext.getRelays()

	const backupEvent = await getNip78Event(pubkey, Object.keys(relays), dTag)
	if (!backupEvent) {
		return "";
	}
	const decrypted = await ext.decrypt(pubkey, backupEvent.content)
	return decrypted;
}


export async function saveNip78Event(ext: IdentityNostrApi, backup: string, dTag: string): Promise<number> {

	const pubkey = await ext.getPublicKey()
	const relays = await ext.getRelays()
	const encrypted = await ext.encrypt(pubkey, backup)

	const backupEvent = newNip78Event(encrypted, pubkey, dTag)

	const signed = await ext.signEvent(backupEvent)

	await publishNostrEvent(signed, Object.keys(relays))
	return signed.created_at
}




const lastSourceCreatedAt = new Map<string, number>();

export async function saveSourceDocEvent(ext: IdentityNostrApi, backup: string, dTag: string): Promise<number> {

	const pubkey = await ext.getPublicKey()
	const relays = await ext.getRelays()
	const encrypted = await ext.encrypt(pubkey, backup)

	const key = `${pubkey}:${dTag}`
	const nowSec = Math.floor(Date.now() / 1000)
	const prevSec = lastSourceCreatedAt.get(key)
	const createdAt = prevSec !== undefined ? Math.max(nowSec, prevSec + 1) : nowSec
	const backupEvent = newSourceDocEvent(encrypted, pubkey, dTag, createdAt)

	const signed = await ext.signEvent(backupEvent)

	await publishNostrEvent(signed, Object.keys(relays))
	lastSourceCreatedAt.set(key, Math.max(prevSec ?? -1, signed.created_at))
	return signed.created_at
}


export async function subscribeToNostrEvents(
	ext: IdentityNostrApi,
	filters: Filter[],
	eventCallback: (decrypted: string) => void
) {
	const pubkey = await ext.getPublicKey()
	const relays = await ext.getRelays()


	const subCloser = subToNip78DocEvents(
		Object.keys(relays),
		filters,
		async event => {
			const decrypted = await ext.decrypt(pubkey, event.content);
			eventCallback(decrypted);
		}
	);

	return subCloser;
}
