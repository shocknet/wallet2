import { nip19 } from "nostr-tools";
import { WsUrlSchema } from "@/lib/urlZod";

const RELEASE_DEPRECATED_BOOTSTRAP_PUBKEY = "76ed45f00cea7bac59d8d0b7d204848f5319d7b96c140ffb6fcbaaab0a13d44e";
const RELEASE_DEPRECATED_BOOTSTRAP_NPUB = nip19.npubEncode(RELEASE_DEPRECATED_BOOTSTRAP_PUBKEY);
const RELEASE_BOOTSTRAP_MIGRATION = "npub1wmk5tuqvafa6ckwc6zmaypyy3af3n4aeds2ql7m0ew42kzsn638q750vrm=nprofile1qyd8wumn8ghj7um5wfn8y7fwwd5x7cmt9ehx2arhdaexkqpqtdthkra4gxe6t4ts9v5cmcqyr38nythcaf2tx3jtru3therj2euq0q85v2";

function getDeprecatedBootstrapPubkey() {
	const npub: string = import.meta.env.VITE_DEPRECATED_BOOTSTRAP_NPUB?.trim() || RELEASE_DEPRECATED_BOOTSTRAP_NPUB;
	const decoded = nip19.decode(npub);
	if (decoded.type !== "npub") throw new Error("VITE_DEPRECATED_BOOTSTRAP_NPUB must be an npub");
	return decoded.data;
}

const deprecatedPubkey = getDeprecatedBootstrapPubkey();
const deprecatedPubkeys = new Set([RELEASE_DEPRECATED_BOOTSTRAP_PUBKEY, deprecatedPubkey]);

export const isDeprecatedBootstrapKey = (pubkey: string) => deprecatedPubkeys.has(pubkey);

function getBootstrapMigration() {
	const migration: string = (import.meta.env.VITE_BOOTSTRAP_MIGRATION ?? RELEASE_BOOTSTRAP_MIGRATION).trim();
	if (!migration) return;
	const [from, nprofile, extra] = migration.split("=").map(value => value.trim());
	if (!from || !nprofile || extra !== undefined) {
		throw new Error("VITE_BOOTSTRAP_MIGRATION must have the form old_npub=new_nprofile");
	}
	const source = nip19.decode(from);
	const target = nip19.decode(nprofile);
	if (source.type !== "npub" || source.data !== deprecatedPubkey) {
		throw new Error("VITE_BOOTSTRAP_MIGRATION must start with VITE_DEPRECATED_BOOTSTRAP_NPUB");
	}
	if (target.type !== "nprofile" || target.data.pubkey === deprecatedPubkey ||
		isDeprecatedBootstrapKey(target.data.pubkey) ||
		!target.data.relays?.length || target.data.relays.some(relay => !WsUrlSchema.safeParse(relay).success)) {
		throw new Error("VITE_BOOTSTRAP_MIGRATION must point to a different nprofile with valid relay URLs");
	}
	return { from: source.data, pubkey: target.data.pubkey, relays: target.data.relays.map(relay => WsUrlSchema.parse(relay)) };
}

export const bootstrapMigration = getBootstrapMigration();

export function getBootstrapMigrationTarget(pubkey: string) {
	if (!bootstrapMigration || pubkey !== bootstrapMigration.from) return undefined;
	return { pubkey: bootstrapMigration.pubkey, relays: bootstrapMigration.relays };
}

export function resolveBootstrapDestination(destination: { pubkey: string; relays?: string[] }) {
	if (!isDeprecatedBootstrapKey(destination.pubkey)) return destination;
	const target = getBootstrapMigrationTarget(destination.pubkey);
	if (!target) {
		throw new Error("This Pub key is deprecated. Ask the operator for a current connection.");
	}
	return target;
}
