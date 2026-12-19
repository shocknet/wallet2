import { AppThunk } from "@/State/store/store"
import { docsSelectors, sourcesActions } from "./slice"
import { identityActions } from "@/State/scoped/backups/identity/slice"
import { BridgeUrlSchema, SourceDocV0, SourceType } from "./schema"
import { WsUrlSchema } from "@/lib/urlZod"
import { LwwFlag, newflag, newLww } from "../../../sync/lww"
import { getDeviceId, NOSTR_PUB_DESTINATION, NOSTR_RELAYS } from "@/constants"
import { isDeprecatedBootstrapKey } from "@/lib/bootstrapRotation"
import { generateNewKeyPair } from "@/Api/helpers"
import { readLiveSourceViewsByLpk, selectSourceViewById } from "./selectors"
import { getNostrClient } from "@/Api/nostr"
import type { NostrKeyPair } from "@/Api/nostrHandler"
import { extractInviteToken } from "@/lib/parse"
import type { Satoshi } from "@/lib/types/units"
export type AddSourceArgs = {
	lpk: string;
	relays: string[];
	keys: NostrKeyPair;
	label?: string | null;
	bridgeUrl?: string | null;
	adminToken?: string | null;
	vanityName?: string;
};

type NprofileConnection = {
	lpk: string;
	relays: string[];
	label?: string;
	bridgeUrl?: string | null;
};





function assertCurrentPubKey(lpk: string) {
	if (isDeprecatedBootstrapKey(lpk)) {
		throw new Error("This Pub key is deprecated. Ask the operator for a current connection.");
	}
}

export const addSource = ({
	lpk,
	relays,
	keys,
	label,
	bridgeUrl,
	adminToken,
	vanityName,
}: AddSourceArgs): AppThunk<void> => (dispatch) => {
	assertCurrentPubKey(lpk);
	const deviceId = getDeviceId();
	const sourceId = `${lpk}-${keys.publicKey}`;

	const relayMap: Record<string, LwwFlag> = {};
	for (const r of relays) {
		const parsed = WsUrlSchema.safeParse(r);
		if (!parsed.success) continue;
		relayMap[parsed.data] = newflag(true, deviceId);
	}
	if (Object.keys(relayMap).length === 0) {
		throw new Error("This nprofile has no relays");
	}


	const parsedBridgeUrl = BridgeUrlSchema.safeParse(bridgeUrl ?? null);
	const normalizedBridgeUrl = parsedBridgeUrl.success ? parsedBridgeUrl.data : null;


	const sourceDoc: SourceDocV0 = {
		doc_type: "doc/shockwallet/source_",
		schema_rev: 0,
		label: newLww(label ?? null, deviceId),
		deleted: newLww(false, deviceId),
		created_at: Date.now(),
		type: SourceType.NPROFILE_SOURCE,
		source_id: sourceId,
		keys,
		lpk,
		relays: relayMap,
		is_ndebit_discoverable: newLww(false, deviceId),
		admin_token: newLww(adminToken ?? null, deviceId),
		bridgeUrl: newLww(normalizedBridgeUrl, deviceId),
	};

	dispatch(sourcesActions._createDraftDoc({ sourceId, draft: sourceDoc }));
	dispatch(onAddSourceDoc(sourceDoc));

	if (vanityName) {
		dispatch(sourcesActions.setVanityName({ sourceId, vanityName }));
	}

	return sourceId;
}

export const onAddSourceDoc = (sourceDoc: SourceDocV0): AppThunk<Promise<void>> => async (dispatch, getState) => {
	const deviceId = getDeviceId();

	if (docsSelectors.selectIds(getState()).length === 1) {
		dispatch(identityActions.setFavoriteSource({ sourceId: sourceDoc.source_id, by: deviceId }));
	}
}

export const addNprofileSource = ({
	lpk,
	relays,
	label,
	bridgeUrl,
}: NprofileConnection): AppThunk<void> => (dispatch) => {
	dispatch(addSource({
		lpk,
		relays,
		keys: generateNewKeyPair(),
		label,
		bridgeUrl,
	}));

}

export const joinNodeWithInvite = ({
	lpk,
	relays,
	inviteToken,
	label,
	bridgeUrl,
}: NprofileConnection & { inviteToken: string }): AppThunk<Promise<"added" | "updated">> => async (dispatch, getState) => {
	assertCurrentPubKey(lpk);
	const sameLpk = readLiveSourceViewsByLpk(getState(), lpk);
	const existing = sameLpk.find((s) => s.receiveDisabled) ?? sameLpk[0];
	if (existing) {
		const client = await getNostrClient({ pubkey: lpk, relays }, existing.keys);
		const res = await client.UseInviteLink({ invite_token: inviteToken });
		if (res.status !== "OK") {
			throw new Error(res.reason);
		}
		const infoRes = await client.GetUserInfo();
		if (infoRes.status === "OK") {
			dispatch(sourcesActions.applyUserInfo({
				sourceId: existing.sourceId,
				balance: infoRes.balance as Satoshi,
				maxWithdrawable: infoRes.max_withdrawable as Satoshi,
				ndebit: infoRes.ndebit,
				noffer: infoRes.noffer,
				nmanage: infoRes.nmanage,
				topicId: infoRes.topic_id,
				canReceiveLightning: infoRes.can_receive_lightning,
				receiveDisabled: infoRes.receive_disabled,
			}));
		}
		return "updated";
	}
	const keys = generateNewKeyPair();
	const client = await getNostrClient({ pubkey: lpk, relays }, keys);
	const res = await client.UseInviteLink({ invite_token: inviteToken });
	if (res.status !== "OK") {
		throw new Error(res.reason);
	}
	dispatch(addSource({ lpk, relays, keys, label, bridgeUrl }));
	return "added";
}

export const linkExistingAccount = ({
	lpk,
	relays,
	token,
	lnAddress,
	label,
	bridgeUrl,
}: NprofileConnection & { token: string; lnAddress: string }): AppThunk<Promise<void>> => async (dispatch) => {
	assertCurrentPubKey(lpk);
	const keys = generateNewKeyPair();
	const client = await getNostrClient({ pubkey: lpk, relays }, keys);
	const res = await client.LinkNPubThroughToken({ token });
	if (res.status !== "OK") {
		throw new Error(res.reason);
	}
	dispatch(addSource({
		lpk,
		relays,
		keys,
		label,
		bridgeUrl,
		vanityName: lnAddress,
	}));

}

export const connectAsAdmin = ({
	lpk,
	relays,
	adminEnrollToken,
	label,
	bridgeUrl,
}: NprofileConnection & { adminEnrollToken: string }): AppThunk<Promise<void>> => async (dispatch, getState) => {
	assertCurrentPubKey(lpk);
	const deviceId = getDeviceId();
	const sameLpk = readLiveSourceViewsByLpk(getState(), lpk);
	const existingAdmin = sameLpk.find((s) => !!s.adminToken);

	// Already admin with this enroll token — nothing to do.
	if (existingAdmin && existingAdmin.adminToken === adminEnrollToken) {
		return;
	}

	// Prefer an existing same-lpk source: previous admin (token rotated) or any non-admin.
	const target = existingAdmin ?? sameLpk[0];
	if (target) {
		const client = await getNostrClient({ pubkey: lpk, relays }, target.keys);
		const res = await client.EnrollAdminToken({ admin_token: adminEnrollToken });
		if (res.status !== "OK") {
			throw new Error(res.reason);
		}
		dispatch(sourcesActions.updateAdminToken({
			sourceId: target.sourceId,
			adminToken: adminEnrollToken,
			by: deviceId,
		}));
		return;
	}

	// No source for this node yet — create one as admin.
	const keys = generateNewKeyPair();
	const client = await getNostrClient({ pubkey: lpk, relays }, keys);
	const res = await client.EnrollAdminToken({ admin_token: adminEnrollToken });
	if (res.status !== "OK") {
		throw new Error(res.reason);
	}
	dispatch(addSource({
		lpk,
		relays,
		keys,
		label,
		bridgeUrl,
		adminToken: adminEnrollToken,
	}));
}

export const addBootstrapSource = (): AppThunk<Promise<void>> => async (dispatch) => {
	if (isDeprecatedBootstrapKey(NOSTR_PUB_DESTINATION)) {
		throw new Error("The configured bootstrap Pub is deprecated.");
	}
	await dispatch(addSource({
		lpk: NOSTR_PUB_DESTINATION,
		relays: NOSTR_RELAYS,
		keys: generateNewKeyPair(),
		label: "Bootstrap Node",
	}));
}

export const removeSource = (sourceId: string): AppThunk<void> => async (dispatch, getState) => {
	const deviceId = getDeviceId();

	const source = docsSelectors.selectById(getState(), sourceId);
	if (!source) {
		return;
	}

	dispatch(sourcesActions.markDeleted({ sourceId, by: deviceId }));
}

export const unlockSourceWithInvite = (args: {
	sourceId: string;
	inviteCode: string;
}): AppThunk<Promise<void>> => async (dispatch, getState) => {
	const token = extractInviteToken(args.inviteCode);
	if (!token) {
		throw new Error("Enter a valid invite code");
	}
	const view = selectSourceViewById(getState(), args.sourceId);
	if (!view) {
		throw new Error("Source not found");
	}
	const client = await getNostrClient({ pubkey: view.lpk, relays: view.relays }, view.keys);
	const res = await client.UseInviteLink({ invite_token: token });
	if (res.status !== "OK") {
		throw new Error(res.reason || "Invalid or already used invite code");
	}
	const infoRes = await client.GetUserInfo();
	if (infoRes.status !== "OK") {
		throw new Error(infoRes.reason || "Failed to refresh account state");
	}
	dispatch(sourcesActions.applyUserInfo({
		sourceId: args.sourceId,
		balance: infoRes.balance as Satoshi,
		maxWithdrawable: infoRes.max_withdrawable as Satoshi,
		ndebit: infoRes.ndebit,
		noffer: infoRes.noffer,
		nmanage: infoRes.nmanage,
		topicId: infoRes.topic_id,
		canReceiveLightning: infoRes.can_receive_lightning,
		receiveDisabled: infoRes.receive_disabled,
	}));
}
