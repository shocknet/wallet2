import AES from "crypto-js/aes";
import encUtf8 from "crypto-js/enc-utf8";


import { generateNewKeyPair } from "@/Api/helpers";
import { Filesystem, Directory } from "@capacitor/filesystem";
import { isPlatform } from "@ionic/react";
import { HexKeySchema } from "@/lib/regex";
import {
	legacySourcesFromBackupDocument,
	migrateToDocs,
} from "@/shell/migrations/deviceToIdentities";
import type { LegacySourceDoc } from "@/shell/migrations/deviceToIdentities/legacySources/migrateToDocs";

function timestampName(prefix: string, ext = "dat") {
	const ts = new Date().toLocaleString().replace(/[,:\s/]/g, "-");
	return `${prefix}-${ts}.${ext}`;
}

export async function downloadNsecBackup(nsec: string, passphrase: string, filename?: string) {
	if (!nsec) throw new Error("Missing nsec");
	if (!passphrase) throw new Error("Missing passphrase");

	const ciphertext = AES.encrypt(nsec, passphrase).toString();

	const name = filename ?? timestampName("nsec-backup");

	if (!isPlatform("hybrid")) {

		const blob = new Blob([ciphertext], { type: "text/plain" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = name;
		document.body.appendChild(a);
		a.click();
		a.remove();
		URL.revokeObjectURL(url);
	} else {

		await Filesystem.writeFile({
			path: name,
			data: ciphertext, // text string
			directory: Directory.Documents,
			recursive: true,
		});
	}
}



export type ImportedFileBackup = {
	privateKey: string;
	sources: LegacySourceDoc[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function legacyFileBackup(parsed: unknown): ImportedFileBackup {
	const record = isRecord(parsed) ? parsed : {};
	const sources = migrateToDocs(legacySourcesFromBackupDocument(record, undefined));
	if (sources.length === 0) {
		throw new Error("No sources found in this legacy file backup.");
	}
	return {
		privateKey: generateNewKeyPair().privateKey,
		sources,
	};
}

export async function importBackupFileText(fileText: string, passphrase: string): Promise<ImportedFileBackup> {
	if (!fileText) throw new Error("Empty file");
	if (!passphrase) throw new Error("Missing passphrase");


	const maybeDataUrl = /^data:.*?;base64,/.test(fileText);
	const ciphertext = maybeDataUrl ? atob(fileText.split(",")[1] ?? "") : fileText;


	let plaintext = "";
	try {
		plaintext = AES.decrypt(ciphertext, passphrase).toString(encUtf8);
	} catch {
		throw new Error("Decryption failed (wrong password or corrupt file)");
	}
	if (!plaintext) {
		throw new Error("Wrong password or empty decrypted payload");
	}


	const privateKey = HexKeySchema.safeParse(plaintext.trim());
	if (privateKey.success) {
		return { privateKey: privateKey.data, sources: [] };
	}

	try {
		return legacyFileBackup(JSON.parse(plaintext));
	} catch (error) {
		if (error instanceof SyntaxError) {
			throw new Error("This file is not a Nostr private key or a legacy wallet backup.");
		}
		throw error;
	}
}



