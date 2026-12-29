import { test } from "node:test";
import assert from "node:assert/strict";

import { migrateSettings } from "../src/core/settings";
import { assertRemoteOptions, validateRemoteOptions } from "../src/core/remote/options";
import { ConfigSyncError } from "../src/core/errors";
import { SETTINGS_SCHEMA_VERSION } from "../src/core/types";
import { decryptLocalSecret, encryptLocalSecret } from "../src/core/secretbox";

test("T15：设置迁移把 v1 的 pluginSelection 数组转成映射并规范化坏字段", () => {
	const legacy = {
		schemaVersion: 1,
		hubPath: "/hub",
		pluginSelection: ["dataview", "templater", ""],
		targets: "not-an-array",
		excludedPlugins: undefined,
		categories: [],
	};
	const out = migrateSettings(legacy);
	assert.equal(out.schemaVersion, SETTINGS_SCHEMA_VERSION);
	assert.deepEqual(out.pluginSelection, { dataview: true, templater: true });
	assert.deepEqual(out.targets, []);
	assert.deepEqual(out.excludedPlugins, []);
	assert.equal(out.hubPath, "/hub");
	assert.equal(out.categories, undefined, "类型错误的对象字段应删除，交给默认值补齐");
});

test("T15：设置迁移对空 / 非对象输入返回空对象", () => {
	assert.deepEqual(migrateSettings(null), {});
	assert.deepEqual(migrateSettings("x"), {});
	assert.deepEqual(migrateSettings([1, 2]), {});
});

test("T15：远端 options schema 校验必填项与未知键", () => {
	assert.deepEqual(validateRemoteOptions("github", { token: "t", owner: "o", repo: "r" }), []);
	assert.deepEqual(validateRemoteOptions("github", { token: "t", owner: "o" }), [{ kind: "missing", field: "repo" }]);
	assert.deepEqual(validateRemoteOptions("webdav", { url: "u", user: "u", password: "p", urlTypo: "x" }), [
		{ kind: "unknown", field: "urlTypo" },
	]);
	// OAuth 内部字段属于合法键
	assert.deepEqual(
		validateRemoteOptions("googledrive", {
			clientId: "cid",
			accessToken: "a",
			refreshToken: "r",
			expiresAt: "1",
			authorizedAt: "now",
		}),
		[]
	);
	assert.throws(
		() => assertRemoteOptions("local", {}),
		(e: unknown) => e instanceof ConfigSyncError && e.code === "err.remoteOptionMissing"
	);
});

test("T17：本机密钥 AES 加密可解回原文，且不明文出现", () => {
	const plain = "ghp_secret_token_1234567890";
	const enc = encryptLocalSecret(plain);
	assert.ok(enc.startsWith("enc:local:"));
	assert.equal(enc.includes(plain), false);
	assert.equal(decryptLocalSecret(enc), plain);
	// 重复加密不叠层
	assert.equal(encryptLocalSecret(enc), enc);
	// 篡改 / 换密钥后解不开时原样返回，不炸栈
	const broken = enc.slice(0, -4) + "AAAA";
	assert.equal(decryptLocalSecret(broken), broken);
	// 明文 / 其他前缀原样返回
	assert.equal(decryptLocalSecret("plain-token"), "plain-token");
});
