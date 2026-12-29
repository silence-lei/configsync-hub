/**
 * 本机对称加密（T17 的兜底方案）：AES-256-GCM，密钥由「主机名 + 系统用户名」派生。
 *
 * 仅在 Electron safeStorage 不可用时使用；可防止明文直接泄露，
 * 但换机器 / 换系统账号后无法解密（需要重新填写凭据）。
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";
import { hostname, userInfo } from "os";

const LOCAL_PREFIX = "enc:local:";
const IV_BYTES = 12;
const TAG_BYTES = 16;

function machineKey(): Buffer {
	let user = "";
	try {
		user = userInfo().username;
	} catch {
		user = "";
	}
	return createHash("sha256").update(`configsync-hub:${hostname()}:${user}`).digest();
}

export function isLocalSecret(value: string): boolean {
	return value.startsWith(LOCAL_PREFIX);
}

export function encryptLocalSecret(plain: string): string {
	if (!plain || isLocalSecret(plain)) return plain;
	const iv = randomBytes(IV_BYTES);
	const cipher = createCipheriv("aes-256-gcm", machineKey(), iv);
	const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
	const tag = cipher.getAuthTag();
	return LOCAL_PREFIX + Buffer.concat([iv, tag, encrypted]).toString("base64");
}

export function decryptLocalSecret(stored: string): string {
	if (!isLocalSecret(stored)) return stored;
	try {
		const raw = Buffer.from(stored.slice(LOCAL_PREFIX.length), "base64");
		if (raw.length <= IV_BYTES + TAG_BYTES) return stored;
		const iv = raw.subarray(0, IV_BYTES);
		const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
		const data = raw.subarray(IV_BYTES + TAG_BYTES);
		const decipher = createDecipheriv("aes-256-gcm", machineKey(), iv);
		decipher.setAuthTag(tag);
		return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
	} catch {
		return stored;
	}
}
