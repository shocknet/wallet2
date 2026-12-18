import { LnurlPayServiceResponse, LnurlWithdrawServiceResponse } from "./lnurl";
import { Satoshi } from "./units";
import { DebitPointer, OfferPointer } from "@shocknet/clink-sdk";



/* Standardized types for handling all "bitcoin things" input across shockwallet */
export enum InputClassification {
	BITCOIN_ADDRESS = "Bitcoin address",
	LN_INVOICE = "Lightning invoice",
	LNURL_PAY = "LNURL Pay",
	LNURL_WITHDRAW = "LNURL Withdraw",
	LN_ADDRESS = "Lightning address",
	UNKNOWN = "NO_IDEA",
	NOFFER = "Noffer",
	NDEBIT = "Ndebit",
	NPROFILE = "NProfile"
}

interface ParsedInputBase {
	type: InputClassification;
	data: string;
}

export interface ParsedInvoiceInput extends ParsedInputBase {
	type: InputClassification.LN_INVOICE;
	amount: Satoshi;
	memo?: string;
}

export interface ParsedNprofileInput extends ParsedInputBase {
	type: InputClassification.NPROFILE,
	adminEnrollToken?: string;
	inviteToken?: string;
	relays: string[];
	pubkey: string;
}
export interface ParsedLnurlPayInput extends ParsedInputBase, LnurlPayServiceResponse {
	type: InputClassification.LNURL_PAY;
}
export interface ParsedLightningAddressInput extends ParsedInputBase, LnurlPayServiceResponse {
	type: InputClassification.LN_ADDRESS;
}
export interface ParsedLnurlWithdrawInput extends ParsedInputBase, LnurlWithdrawServiceResponse {
	type: InputClassification.LNURL_WITHDRAW;
}
export interface ParsedBitcoinAddressInput extends ParsedInputBase {
	type: InputClassification.BITCOIN_ADDRESS;
}
export type ParsedNofferInput = ParsedInputBase & {
	type: InputClassification.NOFFER;
	noffer: OfferPointer;
}
export type ParsedNdebitInput = ParsedInputBase & {
	type: InputClassification.NDEBIT;
	ndebit: DebitPointer;
}
export interface ParsedUnknownInput extends ParsedInputBase {
	type: InputClassification.UNKNOWN;
}

export type ParsedInput =
	| ParsedInvoiceInput
	| ParsedLnurlPayInput
	| ParsedLnurlWithdrawInput
	| ParsedBitcoinAddressInput
	| ParsedLightningAddressInput
	| ParsedNofferInput
	| ParsedNdebitInput
	| ParsedUnknownInput
	| ParsedNprofileInput;



