/**
 * 凭据加解密（T17）：优先使用 Electron safeStorage（系统钥匙串 / 凭据管理器），
 * 不可用时退回本机密钥 AES 加密（core/secretbox）。
 *
 * 存储格式：`enc:os:<base64>` 或 `enc:local:<base64>`；
 * 读取到明文值（老 data.json）原样返回，写回时自动升级为加密格式。
 */

import { safeStorage } from "electron";
import { decryptLocalSecret, encryptLocalSecret, isLocalSecret } from "../core/secretbox";

const OS_PREFIX = "enc:os:";

export function isSecretEncryptionAvailable(): boolean {
	try {
		return Boolean(safeStorage?.isEncryptionAvailable?.());
	} catch {
		return false;
	}
}

function isEncrypted(value: string): boolean {
	return value.startsWith(OS_PREFIX) || isLocalSecret(value);
}

export function encryptSecret(plain: string): string {
	if (!plain || isEncrypted(plain)) return plain;
	if (isSecretEncryptionAvailable()) {
		try {
			const encrypted = safeStorage.encryptString?.(plain);
			if (encrypted) return OS_PREFIX + encrypted.toString("base64");
		} catch {
			/* 落到本机密钥兜底 */
		}
	}
	return encryptLocalSecret(plain);
}

export function decryptSecret(stored: string): string {
	if (!stored) return stored;
	if (stored.startsWith(OS_PREFIX)) {
		try {
			const buf = Buffer.from(stored.slice(OS_PREFIX.length), "base64");
			const plain = safeStorage.decryptString?.(buf);
			if (plain !== undefined) return plain;
		} catch {
			/* 解不开则原样返回，由使用方报授权失败 */
		}
		return stored;
	}
	if (isLocalSecret(stored)) return decryptLocalSecret(stored);
	return stored;
}
