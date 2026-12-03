import { ForkedTask, isAnyOf, ListenerEffectAPI, TaskAbortError } from "@reduxjs/toolkit";
import { identityActions, selectIdentityDraft, } from "@/State/scoped/backups/identity/slice";
import { docsSelectors, sourcesActions } from "@/State/scoped/backups/sources/slice";
import type { SourceDocV0 } from "@/State/scoped/backups/sources/schema";
import { saveNip78Event, saveSourceDocEvent } from "@/State/identitiesRegistry/helpers/nostr";
import { getActiveIdentityNostrApi } from "@/State/identitiesRegistry/helpers/identityNostrApi";
import { getSourceDocDtag, identityDocDtag } from "../../identitiesRegistry/helpers/processDocs";
import { ListenerSpec } from "@/State/listeners/lifecycle/lifecycle";
import type { AppDispatch, RootState } from "@/State/store/store";
import { selectActiveIdentity, } from "@/State/identitiesRegistry/slice";
import { listenerKick, publisherFlushRequested } from "../actions";
import { createDeferred } from "@/lib/deferred";
import dLogger from "@/Api/helpers/debugLog";



export const DEBOUNCE_MS = 900;


const isIdentityDirtying = isAnyOf(
	identityActions.setFavoriteSource,
	identityActions.applyRemoteIdentity,
	identityActions.setFiatCurrency,
)

const isSourceDirtying = isAnyOf(
	sourcesActions._createDraftDoc,
	sourcesActions.updateSourceLabel,
	sourcesActions.updateBridgeUrl,
	sourcesActions.updateAdminToken,
	sourcesActions.updateisNDebitDiscoverable,
	sourcesActions.markDeleted,
	sourcesActions.setRelayPresence,
	sourcesActions.applyRemoteSource,
)

type SourceQueue = {
	pending: boolean;
	debounceCancel?: () => void;
	flushing: boolean;
	done: Promise<void>;
};

const sourceQueues = new Map<string, SourceQueue>();
const publishTasks = new Map<string, ForkedTask<void>>();
const identityKey = "identity";

const waitSourceDebounce = async (
	queue: SourceQueue,
	listenerApi: ListenerEffectAPI<RootState, AppDispatch>,
): Promise<"ready" | "restarted" | "aborted"> => {
	if (queue.flushing) return "ready";

	let restarted = false;
	const task = listenerApi.fork(async forkApi => {
		await forkApi.pause(listenerApi.condition(publisherFlushRequested.match, DEBOUNCE_MS));
	});
	queue.debounceCancel = () => {
		restarted = true;
		task.cancel();
	};
	try {
		const res = await task.result;
		if (restarted) return "restarted";
		if (res.status === "cancelled") return "aborted";
		return "ready";
	} finally {
		queue.debounceCancel = undefined;
	}
};

const writeSourceSnapshot = async (
	identityPubkey: string,
	sourceId: string,
	listenerApi: ListenerEffectAPI<RootState, AppDispatch>,
	log: ReturnType<typeof dLogger.withContext>,
) => {
	try {
		const identityApi = await getActiveIdentityNostrApi(listenerApi.getState);
		const dTag = await getSourceDocDtag(identityPubkey, sourceId);

		const current = docsSelectors.selectById(listenerApi.getState(), sourceId);
		if (!current || !current.dirty) return;
		const snapshot: SourceDocV0 = current.draft;

		await saveSourceDocEvent(identityApi, JSON.stringify(snapshot), dTag);

		const sameIdentity = selectActiveIdentity(listenerApi.getState())?.pubkey === identityPubkey;
		if (!listenerApi.signal.aborted && sameIdentity) {
			listenerApi.dispatch(sourcesActions.ackPublished({
				sourceId,
				published: snapshot,
				when: Date.now(),
			}));
		}
	} catch (err) {
		if (err instanceof TaskAbortError) {
			log.info("task aborted", { error: err });
		} else {
			log.error("publisher error", { error: err });
		}
	}
};

const runSourceQueue = async (
	identityPubkey: string,
	sourceId: string,
	queue: SourceQueue,
	listenerApi: ListenerEffectAPI<RootState, AppDispatch>,
) => {
	const log = dLogger.withContext({
		procedure: "publisher-source",
		data: { sourceId },
	});
	log.info("started");

	while (queue.pending && !listenerApi.signal.aborted) {
		queue.pending = false;

		const waitResult = await waitSourceDebounce(queue, listenerApi);
		if (waitResult === "aborted") return;
		if (waitResult === "restarted") {
			queue.pending = true;
			continue;
		}

		const latest = docsSelectors.selectById(listenerApi.getState(), sourceId);
		if (!latest || !latest.dirty) continue;

		await writeSourceSnapshot(identityPubkey, sourceId, listenerApi, log);
	}
};

const enqueueSourcePublish = (
	sourceId: string,
	listenerApi: ListenerEffectAPI<RootState, AppDispatch>,
) => {
	const identity = selectActiveIdentity(listenerApi.getState());
	if (!identity) return;
	const queueKey = `${identity.pubkey}:${sourceId}`;
	const existing = sourceQueues.get(queueKey);

	if (existing) {
		existing.pending = true;
		existing.debounceCancel?.();
		return existing.done;
	}

	const queue: SourceQueue = {
		pending: true,
		flushing: false,
		done: Promise.resolve(),
	};
	sourceQueues.set(queueKey, queue);
	queue.done = runSourceQueue(identity.pubkey, sourceId, queue, listenerApi)
		.finally(() => {
			if (sourceQueues.get(queueKey) === queue) {
				sourceQueues.delete(queueKey);
			}
		});
	return queue.done;
};


export const publisherSpec: ListenerSpec<RootState, AppDispatch> = {
	name: "publisher",
	listeners: [
		(add) =>
			add({
				actionCreator: listenerKick,
				effect: async (_, listenerApi) => {
					const pending = docsSelectors
						.selectAll(listenerApi.getState())
						.filter(source => source.dirty && source.pendingBootstrapSync);
					await Promise.all(
						pending.map(source => enqueueSourcePublish(source.draft.source_id, listenerApi)),
					);
				},
			}),
		(add) =>
			add({
				predicate: (action, state) => {
					if (!isSourceDirtying(action)) return false;
					const { sourceId } = action.payload;
					const source = docsSelectors.selectById(state, sourceId);
					if (!source || !source.dirty) {
						return false;
					}

					return true;
				},
				effect: async (action, listenerApi) => {
					const { sourceId } = action.payload as { sourceId: string };
					await enqueueSourcePublish(sourceId, listenerApi);
				}
			}),
		(add) =>
			add({
				predicate: (action, state) => {
					if (!isIdentityDirtying(action)) return false;

					if (!state.scoped!.identity.dirty) return false;

					return true
				},
				effect: async (_, listenerApi) => {
					const log = dLogger.withContext({
						procedure: "publisher-identity"
					});
					log.info("started");

					const state = listenerApi.getState();

					const identityApi = await getActiveIdentityNostrApi(listenerApi.getState);
					const draft = selectIdentityDraft(state)!;


					publishTasks.get(identityKey)?.cancel(); // cancel previous buffered write, if any

					const task = listenerApi.fork(async forkApi => {
						try {
							await forkApi.pause(listenerApi.condition(publisherFlushRequested.match, DEBOUNCE_MS));

							/* not forkApi.pause'd, because it's just a network write we don't care about */
							await saveNip78Event(identityApi, JSON.stringify(draft), identityDocDtag);

							if (!forkApi.signal.aborted)
								listenerApi.dispatch(identityActions.ackPublished({ when: Date.now() }));

						} catch (err) {
							if (err instanceof TaskAbortError) {
								log.info("task aborted", { error: err });
							} else {
								log.error("publisher error", { error: err });
							}
						} finally {
							publishTasks.delete(identityKey);
						}
					});
					publishTasks.set(identityKey, task);
					await task.result;
				}
			}),

		(add) =>
			add({
				actionCreator: publisherFlushRequested,
				effect: async (action) => {
					const { deferred } = action.payload;
					for (const queue of sourceQueues.values()) {
						queue.flushing = true;
					}
					await Promise.allSettled([
						...Array.from(sourceQueues.values(), queue => queue.done),
						...Array.from(publishTasks.values(), task => task.result),
					]);

					deferred.resolve();
				}
			})
	],
	beforeUnload: async ({ dispatch }) => {
		const deferred = createDeferred<void>();
		dispatch(publisherFlushRequested({ deferred }));
		return deferred;
	}
}

