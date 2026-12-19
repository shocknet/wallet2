import type { SourceView } from "@/State/scoped/backups/sources/selectors";
import { RECEIVE_TAB_ORDER, type ReceiveMethodId } from "./helpers";

export type ReceiveHave = {
	lnAddress?: string;
	chain?: string;
	noffer?: string;
};

export type ReceiveMethodsState = {
	have: ReceiveHave;
	canReceiveLightning: boolean;
	selection: ReceiveMethodId;
};

export type ReceiveMethodsAction =
	| { type: "patch"; patch: Partial<ReceiveHave> }
	| { type: "setCanReceiveLightning"; canReceiveLightning: boolean }
	| { type: "selectMethod"; method: ReceiveMethodId };

export function createInitialReceiveMethodsState(
	source: Pick<SourceView, "vanityName" | "noffer" | "canReceiveLightning">,
): ReceiveMethodsState {
	const have: ReceiveHave = {
		lnAddress: source.vanityName?.trim() || undefined,
		noffer: source.noffer?.trim() || undefined,
	};
	const canReceiveLightning = source.canReceiveLightning;

	return {
		have,
		canReceiveLightning,
		selection: defaultSelection(have, canReceiveLightning),
	};
}

export function receiveMethodsReducer(
	state: ReceiveMethodsState,
	action: ReceiveMethodsAction,
): ReceiveMethodsState {
	switch (action.type) {
		case "patch":
			return {
				...state,
				have: applyPatch(state.have, action.patch),
			};
		case "setCanReceiveLightning": {
			if (state.canReceiveLightning === action.canReceiveLightning) return state;
			const nextSelection = selectionFor(state.selection, state.have, action.canReceiveLightning)
				?? defaultSelection(state.have, action.canReceiveLightning);
			return {
				...state,
				canReceiveLightning: action.canReceiveLightning,
				selection: nextSelection,
			};
		}
		case "selectMethod": {
			const selection = selectionFor(action.method, state.have, state.canReceiveLightning);
			if (!selection) return state;
			return { ...state, selection };
		}
	}
}

function applyPatch(
	have: ReceiveHave,
	patch: Partial<ReceiveHave>,
): ReceiveHave {
	const next: ReceiveHave = { ...have };
	if (patch.lnAddress) next.lnAddress = patch.lnAddress;
	if (patch.chain) next.chain = patch.chain;
	if (patch.noffer) next.noffer = patch.noffer;
	return next;
}

function selectionFor(
	method: ReceiveMethodId,
	have: ReceiveHave,
	canReceiveLightning: boolean,
): ReceiveMethodId | null {
	if (!canReceiveLightning) {
		return method === "chain" ? "chain" : null;
	}
	switch (method) {
		case "invoice":
			return "invoice";
		case "ln-address":
			return have.lnAddress ? method : null;
		case "chain":
			return have.chain ? method : null;
		case "noffer":
			return have.noffer ? method : null;
	}
}

function defaultSelection(
	have: ReceiveHave,
	canReceiveLightning: boolean,
): ReceiveMethodId {
	if (!canReceiveLightning) return "chain";
	for (const method of RECEIVE_TAB_ORDER) {
		if (selectionFor(method, have, canReceiveLightning)) return method;
	}
	return "invoice";
}
