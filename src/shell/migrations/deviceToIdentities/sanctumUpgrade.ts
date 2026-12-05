import { isAxiosError } from "axios";
import type { TokensData } from "sanctum-sdk";
import { getKeyLinkClient } from "@/Api/keylink/http";
import { getDeviceId } from "@/constants";
import { DeviceToIdentitiesMigrationError } from "./errors";

export class SanctumLegacyUpgradeRefusedError extends Error {
	readonly name = "SanctumLegacyUpgradeRefusedError";
}

export async function upgradeLegacySanctumAccessToken(
	legacyAccessToken: string,
): Promise<TokensData> {
	const client = getKeyLinkClient(legacyAccessToken);

	try {
		const result = await client.UpgradeLegacyAccessToken({
			access_token: legacyAccessToken,
			client_key: getDeviceId(),
		});

		if (result.status === "ERROR") {
			throw new SanctumLegacyUpgradeRefusedError(result.reason);
		}

		const { status: _status, ...tokensData } = result;
		return tokensData as TokensData;
	} catch (error) {
		if (
			error instanceof DeviceToIdentitiesMigrationError
			|| error instanceof SanctumLegacyUpgradeRefusedError
		) {
			throw error;
		}

		if (isAxiosError(error) && !error.response) {
			throw new DeviceToIdentitiesMigrationError(
				"Could not reach Sanctum",
				"Could not reach Sanctum to upgrade your access token.",
				"Check your connection and try again.",
			);
		}

		const message = error instanceof Error ? error.message : String(error);
		throw new DeviceToIdentitiesMigrationError(
			"Could not upgrade Sanctum access",
			message,
		);
	}
}
