import type { NostrKeyPair } from "@/lib/regex";

export type SourceToMigrate = {
	slice: "payTo" | "spendFrom";
	id: string;
	lpk: string;
	relays: string[];
	label?: string;
	keys: NostrKeyPair;
	vanityName?: string;
	bridgeUrl?: string;
	isNdebitDiscoverable?: boolean;
	adminToken?: string;
};
