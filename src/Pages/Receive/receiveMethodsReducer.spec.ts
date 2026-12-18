import { describe, expect, it } from "vitest";
import {
	createInitialReceiveMethodsState,
	receiveMethodsReducer,
} from "./receiveMethodsReducer";

describe("receiveMethodsReducer", () => {
	it("selects chain when canReceiveLightning is false and blocks lightning methods", () => {
		const initial = createInitialReceiveMethodsState({
			vanityName: "alice@pub.example",
			noffer: "noffer1abc",
			canReceiveLightning: false,
		});
		expect(initial.selection).toBe("chain");

		const afterInvoice = receiveMethodsReducer(initial, { type: "selectMethod", method: "invoice" });
		expect(afterInvoice.selection).toBe("chain");

		const afterNoffer = receiveMethodsReducer(initial, { type: "selectMethod", method: "noffer" });
		expect(afterNoffer.selection).toBe("chain");
	});

	it("switches selection to chain when canReceiveLightning turns false", () => {
		const initial = createInitialReceiveMethodsState({
			vanityName: "alice@pub.example",
			noffer: "noffer1abc",
			canReceiveLightning: true,
		});
		expect(initial.selection).toBe("ln-address");

		const disabled = receiveMethodsReducer(initial, {
			type: "setCanReceiveLightning",
			canReceiveLightning: false,
		});
		expect(disabled.selection).toBe("chain");
	});

	it("keeps invoice and lightning methods available when canReceiveLightning is true", () => {
		const initial = createInitialReceiveMethodsState({
			vanityName: undefined,
			noffer: undefined,
			canReceiveLightning: true,
		});
		expect(initial.selection).toBe("invoice");

		const patched = receiveMethodsReducer(initial, {
			type: "patch",
			patch: { chain: "bc1qexample" },
		});
		const selectedChain = receiveMethodsReducer(patched, {
			type: "selectMethod",
			method: "chain",
		});
		expect(selectedChain.selection).toBe("chain");
	});
});
