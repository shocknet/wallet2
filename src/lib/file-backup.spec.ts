import AES from "crypto-js/aes";
import { bytesToHex } from "@noble/hashes/utils";
import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import { describe, expect, it } from "vitest";
import { NOSTR_PRIVATE_KEY_STORAGE_KEY } from "@/constants";
import { importBackupFileText } from "./file-backup";

const passphrase = "backup-password";
const relay = "wss://relay.shock.network";

function backupFile(contents: string, password = passphrase) {
	return AES.encrypt(contents, password).toString();
}

function keyPair() {
	const secret = generateSecretKey();
	return {
		privateKey: bytesToHex(secret),
		publicKey: getPublicKey(secret),
	};
}

function storedKeys(pair: { privateKey: string; publicKey: string }) {
	return { privateKey: pair.privateKey, publicKey: pair.publicKey };
}

function pubSource(pubkey: string, keys?: { privateKey: string; publicKey: string }) {
	return {
		pasteField: nip19.nprofileEncode({ pubkey, relays: [relay] }),
		...(keys ? { keys } : {}),
	};
}

describe("importBackupFileText", () => {
	it("returns the private key and no sources", async () => {
		const keys = keyPair();

		await expect(importBackupFileText(backupFile(keys.privateKey), passphrase)).resolves.toEqual({
			privateKey: keys.privateKey,
			sources: [],
		});
	});

	it("imports a legacy dump as a new identity and keeps a source's own keys", async () => {
		const device = keyPair();
		const source = keyPair();
		const pub = keyPair();
		const dump = {
			[NOSTR_PRIVATE_KEY_STORAGE_KEY]: device.privateKey,
			payTo: [pubSource(pub.publicKey, storedKeys(source))],
		};

		const imported = await importBackupFileText(backupFile(JSON.stringify(dump)), passphrase);

		expect(imported.privateKey).toMatch(/^[0-9a-f]{64}$/);
		expect(imported.privateKey).not.toBe(device.privateKey);
		expect(imported.sources).toEqual([
			expect.objectContaining({
				lpk: pub.publicKey,
				keys: storedKeys(source),
			}),
		]);
	});

	it("uses the dump's nostr private key when a source has none", async () => {
		const device = keyPair();
		const pub = keyPair();
		const dump = {
			[NOSTR_PRIVATE_KEY_STORAGE_KEY]: device.privateKey,
			payTo: [pubSource(pub.publicKey)],
		};

		const imported = await importBackupFileText(backupFile(JSON.stringify(dump)), passphrase);

		expect(imported.privateKey).not.toBe(device.privateKey);
		expect(imported.sources).toEqual([
			expect.objectContaining({
				lpk: pub.publicKey,
				keys: storedKeys(device),
			}),
		]);
	});

	it("drops a keyless source when the dump's nostr private key is not hex or is missing", async () => {
		const source = keyPair();
		const keyedPub = keyPair();
		const keylessPub = keyPair();
		const dump = {
			[NOSTR_PRIVATE_KEY_STORAGE_KEY]: "not-a-key",
			payTo: [
				pubSource(keyedPub.publicKey, storedKeys(source)),
				pubSource(keylessPub.publicKey),
			],
		};

		const imported = await importBackupFileText(backupFile(JSON.stringify(dump)), passphrase);

		expect(imported.sources).toEqual([
			expect.objectContaining({
				lpk: keyedPub.publicKey,
				keys: storedKeys(source),
			}),
		]);
	});

	it("rejects a legacy dump that contains no sources", async () => {
		const dump = { payTo: [], spendFrom: [] };

		await expect(importBackupFileText(backupFile(JSON.stringify(dump)), passphrase)).rejects.toThrow(
			/No sources found/,
		);
	});

	it("rejects a file that is neither a private key nor a legacy dump", async () => {
		await expect(importBackupFileText(backupFile("not a backup"), passphrase)).rejects.toThrow(
			/not a Nostr private key or a legacy wallet backup/,
		);
	});

	it("rejects a file when the passphrase is wrong", async () => {
		const keys = keyPair();

		await expect(importBackupFileText(backupFile(keys.privateKey), "wrong-password")).rejects.toThrow(
			/wrong password/i,
		);
	});
});
