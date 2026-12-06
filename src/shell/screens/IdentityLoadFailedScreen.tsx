import { ShellFailureLayout } from "./ShellFailureLayout";
import { useAppDispatch } from "@/State/store/hooks";
import { cancelIdentityUnlock, requestIdentityUnlock } from "../coordinator";
import { truncateTextMiddle } from "@/lib/format";

export function IdentityLoadFailedScreen({
	identityId,
	message,
}: {
	identityId: string;
	message: string;
}) {
	const dispatch = useAppDispatch();

	return (
		<ShellFailureLayout
			title="Couldn't load profile"
			message={message}
			detail="Try again or choose another profile to continue."
			meta={
				<p className="font-mono text-xs text-faint">
					{truncateTextMiddle(identityId, 10, 10, "…")}
				</p>
			}
			actions={[
				{
					key: "retry",
					label: "Try again",
					primary: true,
					onClick: () => {
						dispatch(
							requestIdentityUnlock({
								identityId,
								reason: "user-selected",
							}),
						);
					},
				},
				{
					key: "choose-another",
					label: "Choose another profile",
					onClick: () => {
						dispatch(cancelIdentityUnlock());
					},
				},
			]}
		/>
	);
}
