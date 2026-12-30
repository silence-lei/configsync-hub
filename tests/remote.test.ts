import { test } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";

import { MemoryFs } from "./memoryFs";
import { HubManifest, RemoteConfig, RemoteSnapshotMeta } from "../src/core/types";
import {
	packHubSnapshot,
	planRemote,
	pullFromRemote,
	pushToRemote,
	unpackHubSnapshot,
	backupHub,
} from "../src/core/remote/sync";
import { compareVersions, RemoteTransport } from "../src/core/remote/types";
import { scanPluginInventory } from "../src/core/inventory";
import { manifestPluginIds } from "../src/core/manifest";
import { buildRuleSet } from "../src/core/rules";
import { defaultSettings } from "../src/core/types";

const HUB = "/hub";
const SOURCE = "/vaults/master";

function seedHub(fs: MemoryFs, version = "2026.10.13-1"): void {
	const manifest: HubManifest = {
		schemaVersion: 1,
		configVersion: version,
		updatedAt: "2026-10-13T00:00:00.000Z",
		sourceVault: "master",
		files: [],
	};
	fs.seed(path.join(HUB, "manifest.json"), JSON.stringify(manifest));
	fs.seed(path.join(HUB, "config/hotkeys.json"), JSON.stringify({ k: 1 }));
	fs.seed(path.join(HUB, "config/plugins/dataview/main.js"), "console.log('dv')");
	fs.seed(path.join(HUB, "config/plugins/dataview/manifest.json"), JSON.stringify({ id: "dataview", version: "0.5.0" }));
}

/** 只搬运一个 zip 的假远端，用来测试编排逻辑 */
class FakeTransport implements RemoteTransport {
	kind = "local" as const;
	store: { data: Buffer; meta: RemoteSnapshotMeta } | null = null;
	tested = 0;

	async readMeta(): Promise<RemoteSnapshotMeta | null> {
		return this.store ? this.store.meta : null;
	}
	async download(): Promise<{ meta: RemoteSnapshotMeta; data: Buffer }> {
		if (!this.store) throw new Error("远端没有快照");
		return this.store;
	}
	async upload(_cfg: RemoteConfig, snapshot: Buffer, meta: RemoteSnapshotMeta): Promise<void> {
		this.store = { data: Buffer.from(snapshot), meta: { ...meta } };
	}
	async test(): Promise<void> {
		this.tested++;
	}
}

function remoteCfg(): RemoteConfig {
	return { id: "r1", kind: "local", name: "fake", enabled: true, options: {} };
}

test("Hub 快照打包后能完整还原（含 clean 清理多余文件）", async () => {
	const fs = new MemoryFs();
	seedHub(fs);

	const packed = await packHubSnapshot(fs, HUB);
	assert.equal(packed.meta.version, "2026.10.13-1");
	assert.ok(packed.fileCount >= 4, `快照应包含 config 与 manifest，实际 ${packed.fileCount}`);

	// 改动 + 新增 + 删除后再还原
	fs.seed(path.join(HUB, "config/hotkeys.json"), JSON.stringify({ k: 999 }));
	fs.seed(path.join(HUB, "config/extra.json"), JSON.stringify({ extra: true }));
	await fs.remove(path.join(HUB, "config/plugins/dataview/main.js"));

	const res = await unpackHubSnapshot(fs, HUB, packed.snapshot, { clean: true });
	assert.equal(res.version, "2026.10.13-1");
	assert.equal(JSON.parse(fs.read(path.join(HUB, "config/hotkeys.json")) ?? "{}").k, 1, "被改动的文件应还原");
	assert.equal(fs.has(path.join(HUB, "config/extra.json")), false, "快照里没有的文件应被清理");
	assert.equal(fs.has(path.join(HUB, "config/plugins/dataview/main.js")), true, "被删除的文件应恢复");
});

test("推送到远端后版本一致时拉取为空操作", async () => {
	const fs = new MemoryFs();
	seedHub(fs);
	const t = new FakeTransport();
	const cfg = remoteCfg();

	const pushed = await pushToRemote(fs, t, cfg, HUB);
	assert.equal(pushed.version, "2026.10.13-1");
	assert.equal(t.store?.meta.version, "2026.10.13-1");

	const plan = await planRemote(fs, t, cfg, HUB);
	assert.equal(plan.comparison, "same");

	const pulled = await pullFromRemote(fs, t, cfg, HUB, { backup: false });
	assert.equal(pulled.comparison, "same");
	assert.equal(pulled.written, 0);
});

test("远端更新时拉取会写回本地 Hub，并先备份", async () => {
	const fs = new MemoryFs();
	seedHub(fs, "2026.10.13-1");
	const t = new FakeTransport();
	const cfg = remoteCfg();

	await pushToRemote(fs, t, cfg, HUB);

	// 本地改旧（模拟另一台设备），远端是新版本
	seedHub(fs, "2026.10.12-1");
	fs.seed(path.join(HUB, "config/hotkeys.json"), JSON.stringify({ k: 42 }));

	const pulled = await pullFromRemote(fs, t, cfg, HUB, { backup: true });
	assert.equal(pulled.comparison, "remote-newer");
	assert.ok(pulled.written > 0);
	assert.equal(JSON.parse(fs.read(path.join(HUB, "config/hotkeys.json")) ?? "{}").k, 1, "应被远端快照覆盖");
	assert.ok(pulled.backupPath, "拉取前应生成 Hub 备份");
	assert.ok(fs.has(pulled.backupPath!.slice(1)), "备份文件应存在");
});

test("远端为空时本地推送、远端拉取的行为", async () => {
	const fs = new MemoryFs();
	seedHub(fs);
	const t = new FakeTransport();
	const cfg = remoteCfg();
	const plan = await planRemote(fs, t, cfg, HUB);
	assert.equal(plan.comparison, "empty");
	await assert.rejects(() => pullFromRemote(fs, t, cfg, HUB, { backup: false }), /远端还没有快照/);
	await pushToRemote(fs, t, cfg, HUB);
	assert.ok(t.store);
});

test("Hub 备份与 compareVersions 版本比较", async () => {
	const fs = new MemoryFs();
	seedHub(fs);
	const backup = await backupHub(fs, HUB);
	assert.ok(backup);

	assert.equal(compareVersions("2026.10.13-1", "2026.10.13-2"), "remote-newer");
	assert.equal(compareVersions("2026.10.13-2", "2026.10.13-1"), "local-newer");
	assert.equal(compareVersions("2026.10.13-1", "2026.10.13-1"), "same");
	assert.equal(compareVersions("2026.10.13-1", undefined), "empty");
	assert.equal(compareVersions(undefined, "2026.10.13-1"), "remote-newer");
});

test("T01：版本比较按日期+序号数值，-9 与 -10 不反转", () => {
	assert.equal(compareVersions("2026.12.25-9", "2026.12.25-10"), "remote-newer");
	assert.equal(compareVersions("2026.12.25-10", "2026.12.25-9"), "local-newer");
	assert.equal(compareVersions("2026.12.25-99", "2026.12.26-1"), "remote-newer");
	assert.equal(compareVersions("2026.09.30-100", "2026.10.01-1"), "remote-newer");
	assert.equal(compareVersions("2026.12.25-01", "2026.12.25-1"), "same");
});

test("T01：planRemote 使用数值版本比较（-9 与 -10）", async () => {
	const fs = new MemoryFs();
	seedHub(fs, "2026.12.25-9");
	const t = new FakeTransport();
	t.store = {
		data: Buffer.alloc(0),
		meta: { version: "2026.12.25-10", updatedAt: "2026-12-25T00:00:00.000Z", bytes: 0, fileCount: 0 },
	};
	const plan = await planRemote(fs, t, remoteCfg(), HUB);
	assert.equal(plan.localVersion, "2026.12.25-9");
	assert.equal(plan.comparison, "remote-newer");
});

test("T05：本地比远端新时普通拉取被拒绝，强制拉取才覆盖", async () => {
	const fs = new MemoryFs();
	seedHub(fs, "2026.10.13-1");
	const t = new FakeTransport();
	const cfg = remoteCfg();
	await pushToRemote(fs, t, cfg, HUB);

	// 本地改成更新的版本，远端还停留在 10.13-1
	seedHub(fs, "2026.10.14-1");
	const plan = await planRemote(fs, t, cfg, HUB);
	assert.equal(plan.comparison, "local-newer");

	await assert.rejects(() => pullFromRemote(fs, t, cfg, HUB, { backup: false }), /本地 Hub 版本/);
	const manifest = JSON.parse(fs.read(path.join(HUB, "manifest.json")) ?? "{}") as { configVersion: string };
	assert.equal(manifest.configVersion, "2026.10.14-1", "被拒绝的拉取不能改动本地 Hub");

	const pulled = await pullFromRemote(fs, t, cfg, HUB, { backup: false, force: true });
	assert.ok(pulled.written > 0);
	const after = JSON.parse(fs.read(path.join(HUB, "manifest.json")) ?? "{}") as { configVersion: string };
	assert.equal(after.configVersion, "2026.10.13-1", "强制拉取应覆盖为远端版本");
});

test("T03：快照大小与 meta 不一致时中止拉取", async () => {
	const fs = new MemoryFs();
	seedHub(fs, "2026.10.13-1");
	const t = new FakeTransport();
	const cfg = remoteCfg();
	await pushToRemote(fs, t, cfg, HUB);
	assert.ok(t.store);
	t.store = {
		data: t.store.data,
		meta: { ...t.store.meta, version: "2026.10.13-2", bytes: t.store.data.length + 10 },
	};
	await assert.rejects(() => pullFromRemote(fs, t, cfg, HUB, { backup: false }), /快照大小与 meta 不一致/);
});

test("T06：打包 Hub 时单文件读失败会中止并报错", async () => {
	class FailingFs extends MemoryFs {
		failPath: string | null = null;
		async readFile(p: string): Promise<Buffer> {
			if (this.failPath && p === this.failPath) throw new Error("EACCES");
			return super.readFile(p);
		}
	}
	const fs = new FailingFs();
	seedHub(fs);
	fs.failPath = path.join(HUB, "config/hotkeys.json");
	await assert.rejects(() => packHubSnapshot(fs, HUB), /打包 Hub 快照失败/);
	await assert.rejects(() => backupHub(fs, HUB), /备份 Hub 失败/);
});

test("插件清单扫描：Hub + 当前库合并并按 id 排序，排除自身", async () => {
	const fs = new MemoryFs();
	fs.seed(path.join(HUB, "config/plugins/templater/manifest.json"), JSON.stringify({ id: "templater", name: "Templater", version: "2.0.0" }));
	fs.seed(path.join(HUB, "config/plugins/dataview/manifest.json"), JSON.stringify({ id: "dataview", version: "0.5.0" }));
	fs.seed(path.join(SOURCE, ".obsidian/plugins/dataview/manifest.json"), JSON.stringify({ id: "dataview", name: "Dataview", version: "0.5.1" }));
	fs.seed(path.join(SOURCE, ".obsidian/plugins/configsync-hub/manifest.json"), JSON.stringify({ id: "configsync-hub", version: "0.1.0" }));

	const items = await scanPluginInventory(fs, [path.join(HUB, "config"), path.join(SOURCE, ".obsidian")], ["configsync-hub"]);
	assert.deepEqual(
		items.map((i) => i.id),
		["dataview", "templater"]
	);
	assert.equal(items[0].version, "0.5.1", "当前库的版本应覆盖 Hub 中的旧版本");
});

test("逐插件勾选：关闭的插件不参与同步，未列出的默认同步", () => {
	const s = defaultSettings();
	s.pluginSelection = { dataview: false };
	const rules = buildRuleSet(s);

	assert.equal(rules.excludedBy("plugins/dataview/main.js"), "plugin");
	assert.equal(rules.excludedBy("plugins/dataview/data.json"), "plugin");
	assert.equal(rules.excludedBy("plugins/templater/main.js"), "none");
	assert.equal(rules.isSynced("plugins/dataview/main.js"), false);
	assert.equal(rules.isSynced("plugins/templater/main.js"), true);

	// 旧的文本排除列表仍然生效
	const t = defaultSettings();
	t.excludedPlugins = ["templater"];
	const r2 = buildRuleSet(t);
	assert.equal(r2.excludedBy("plugins/templater/main.js"), "plugin");
});

test("插件清单重扫：Hub 物理目录残留的已卸载插件不会再出现", async () => {
	const fs = new MemoryFs();
	const manifest: HubManifest = {
		schemaVersion: 1,
		configVersion: "2026.12.30-1",
		updatedAt: "2026-12-30T00:00:00.000Z",
		files: [
			{ path: "plugins/dataview/manifest.json", sha256: "a", size: 1, mtime: "2026-12-30T00:00:00.000Z" },
			{ path: "plugins/dataview/main.js", sha256: "b", size: 1, mtime: "2026-12-30T00:00:00.000Z" },
		],
	};
	fs.seed(path.join(HUB, "config/plugins/dataview/manifest.json"), JSON.stringify({ id: "dataview", version: "0.5.0" }));
	// Hub 目录里仍残留从源库删除的插件（不在 manifest 中）
	fs.seed(path.join(HUB, "config/plugins/stale-plugin/manifest.json"), JSON.stringify({ id: "stale-plugin", version: "1.0.0" }));
	fs.seed(path.join(SOURCE, ".obsidian/plugins/dataview/manifest.json"), JSON.stringify({ id: "dataview", version: "0.5.1" }));
	fs.seed(path.join(SOURCE, ".obsidian/plugins/new-in-vault/manifest.json"), JSON.stringify({ id: "new-in-vault", version: "2.0.0" }));

	const items = await scanPluginInventory(
		fs,
		[{ dir: path.join(HUB, "config"), allowIds: manifestPluginIds(manifest) }, path.join(SOURCE, ".obsidian")],
		["configsync-hub"]
	);
	const ids = items.map((i) => i.id);
	assert.deepEqual(ids, ["dataview", "new-in-vault"]);
	assert.ok(!ids.includes("stale-plugin"), "Hub 中不在 manifest 的孤儿插件不应显示");
});
