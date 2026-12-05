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
				"This wallet was backing up through Sanctum, and Sanctum could not be reached to upgrade that access.",
				"Check your connection and try again. Continue with local sources keeps the sources stored on this device and leaves that backup subscription behind.",
			);
		}

		const message = error instanceof Error ? error.message : String(error);
		throw new DeviceToIdentitiesMigrationError(
			"Could not upgrade Sanctum access",
			"This wallet was backing up through Sanctum, and that access could not be upgraded.",
			`${message} Continue with local sources keeps the sources stored on this device and leaves that backup subscription behind.`,
		);
	}
}
