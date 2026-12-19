import { useState } from "react";
import { nip19 } from "nostr-tools";
import { toast } from "react-toastify";
import Toast from "@/Components/Toast";
import QrCode from "@/Components/QrCode";
import type { AppApiError } from "@/State/api/api";
import { useCreateOneTimeInviteLinkMutation } from "@/Pages/Metrics/pubDashApi";
import type { BeaconEnrollState } from "@/Pages/Sources/AddSourceModal/common/enrollGate";

const POLICY_OPTIONS: { value: BeaconEnrollState; label: string; hint: string }[] = [
	{
		value: "open",
		label: "Open",
		hint: "Anyone with your node's nprofile can create an account.",
	},
	{
		value: "invite_only",
		label: "Invite only",
		hint: "New accounts require a one-time invite code.",
	},
	{
		value: "closed",
		label: "Closed",
		hint: "No new accounts, including invites. Existing users and admin pairing still work.",
	},
];

type GeneratedInvite = {
	code: string;
	sats: number;
};

export function AccountAccessSection({
	sourceId,
	lpk,
	relays,
	enrollState,
	locked,
	disabled,
	onChangePolicy,
}: {
	sourceId: string;
	lpk: string;
	relays: string[];
	enrollState?: BeaconEnrollState;
	locked: boolean;
	disabled: boolean;
	onChangePolicy: (next: BeaconEnrollState) => Promise<void>;
}) {
	const [createInvite, createInviteState] = useCreateOneTimeInviteLinkMutation();
	const [satsText, setSatsText] = useState("0");
	const [invites, setInvites] = useState<GeneratedInvite[]>([]);
	const [qrCode, setQrCode] = useState<string | null>(null);

	const activePolicy = POLICY_OPTIONS.find((o) => o.value === enrollState);
	const isClosed = enrollState === "closed";

	const handleGenerate = async () => {
		const trimmed = satsText.trim();
		const sats = trimmed === "" ? 0 : Number(trimmed);
		if (!Number.isInteger(sats) || sats < 0) {
			toast.error(<Toast title="Invite codes" message="Starting balance must be a non-negative integer" />);
			return;
		}
		try {
			const token = await createInvite({ sourceId, sats }).unwrap();
			const nprofile = nip19.nprofileEncode({ pubkey: lpk, relays });
			const code = `${nprofile}:inv_${token}`;
			setInvites((prev) => [{ code, sats }, ...prev]);
		} catch (e) {
			const msg = (e as AppApiError).message || "Failed to generate invite code";
			toast.error(<Toast title="Invite codes" message={msg} />);
		}
	};

	const handleCopy = async (code: string) => {
		try {
			await navigator.clipboard.writeText(code);
			toast.success(<Toast title="Invite codes" message="Invite code copied" />);
		} catch {
			toast.error(<Toast title="Invite codes" message="Failed to copy invite code" />);
		}
	};

	return (
		<>
			<div className="dash-card setting-stack">
				<div className="setting-block">
					<div className="flex flex-col gap-2">
						<div className="flex items-center gap-2">
							<span className="setting-title">New accounts</span>
							{locked && <span className="status-pill is-locked">Locked by env</span>}
						</div>
						<div className="flex flex-wrap gap-2" role="radiogroup" aria-label="New accounts policy">
							{POLICY_OPTIONS.map((opt) => {
								const selected = enrollState === opt.value;
								return (
									<button
										key={opt.value}
										type="button"
										role="radio"
										aria-checked={selected}
										disabled={disabled || locked}
										className={`rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors ${
											selected
												? "border-[var(--ion-color-primary)] bg-[var(--ion-color-primary)] text-white"
												: "border-[var(--app-border)] bg-transparent text-primary"
										} disabled:cursor-not-allowed disabled:opacity-50`}
										onClick={() => {
											if (!selected) void onChangePolicy(opt.value);
										}}
									>
										{opt.label}
									</button>
								);
							})}
						</div>
						{activePolicy && <p className="setting-hint m-0">{activePolicy.hint}</p>}
					</div>
				</div>
			</div>

			<div className="dash-card setting-stack mt-3">
				<div className="setting-block">
					<div className="flex flex-col gap-3">
						<div>
							<span className="setting-title">Invite codes</span>
							<p className="setting-hint m-0 mt-1">
								{isClosed
									? "New account creation is closed. Existing invite-gated users can still redeem codes."
									: "One-time codes let someone create an account on this Pub."}
							</p>
						</div>

						<div className="flex flex-wrap items-end gap-2">
							<label className="setting-field m-0 flex-1 min-w-[140px]">
								<span className="setting-title">Optional starting balance (sats)</span>
								<input
									type="number"
									min={0}
									step={1}
									value={satsText}
									disabled={disabled || createInviteState.isLoading}
									onChange={(e) => setSatsText(e.target.value)}
								/>
							</label>
							<button
								type="button"
								className="rounded-lg bg-[var(--ion-color-primary)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
								disabled={disabled || createInviteState.isLoading}
								onClick={() => void handleGenerate()}
							>
								{createInviteState.isLoading ? "Generating…" : "Generate"}
							</button>
						</div>

						{invites.length > 0 && (
							<div className="flex flex-col gap-2">
								{invites.map((inv) => (
									<div
										key={inv.code}
										className="flex flex-col gap-2 rounded-xl border border-[var(--app-border)] p-3"
									>
										<div className="flex items-center justify-between gap-2">
											<code className="min-w-0 flex-1 truncate text-xs text-primary">
												{inv.code}
											</code>
											<div className="flex shrink-0 gap-1.5">
												<button
													type="button"
													className="rounded-md border border-[var(--app-border)] px-2.5 py-1 text-xs font-medium text-primary"
													onClick={() => void handleCopy(inv.code)}
												>
													Copy
												</button>
												<button
													type="button"
													className="rounded-md border border-[var(--app-border)] px-2.5 py-1 text-xs font-medium text-primary"
													onClick={() => setQrCode((cur) => (cur === inv.code ? null : inv.code))}
												>
													{qrCode === inv.code ? "Hide QR" : "QR"}
												</button>
											</div>
										</div>
										<span className="text-xs text-muted">
											Unused · {inv.sats.toLocaleString()} sats
										</span>
										{qrCode === inv.code && (
											<div className="mx-auto w-56 pt-1">
												<QrCode value={inv.code} />
											</div>
										)}
									</div>
								))}
							</div>
						)}
					</div>
				</div>
			</div>
		</>
	);
}
