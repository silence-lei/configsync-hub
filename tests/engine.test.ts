import { test } from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";

import { MemoryFs } from "./memoryFs";
import { defaultSettings } from "../src/core/types";
import { buildRuleSet } from "../src/core/rules";
import { applyPlan, planSync, pushToHub, checkHub, vaultStatus, readVaultState, markVaultSynced, pruneHubManifestBackups, countHubManifestBackups } from "../src/core/engine";
import { listBackups, restoreBackup } from "../src/core/backup";
import { readZip } from "../src/core/zip";
import { NullLogger } from "../src/core/logger";
import { ConfigSyncError } from "../src/core/errors";

const SOURCE = "/vaults/master";
const TARGET = "/vaults/notes";
const HUB = "/hub";

function seedSource(fs: MemoryFs): void {
	fs.seed(path.join(SOURCE, ".obsidian/plugins/dataview/main.js"), "console.log('dv')");
	fs.seed(path.join(SOURCE, ".obsidian/plugins/dataview/manifest.json"), JSON.stringify({ id: "dataview", version: "1.2.3" }));
	fs.seed(path.join(SOURCE, ".obsidian/plugins/dataview/data.json"), JSON.stringify({ path: "/Users/me/local" }));
	fs.seed(path.join(SOURCE, ".obsidian/plugins/templater/main.js"), "console.log('tp')");
	fs.seed(path.join(SOURCE, ".obsidian/themes/blue/theme.css"), "body{color:blue}");
	fs.seed(path.join(SOURCE, ".obsidian/snippets/note.css"), ".x{}");
	fs.seed(path.join(SOURCE, ".obsidian/hotkeys.json"), JSON.stringify({ a: 1 }));
	fs.seed(path.join(SOURCE, ".obsidian/community-plugins.json"), JSON.stringify(["dataview", "templater"]));
	fs.seed(path.join(SOURCE, ".obsidian/app.json"), JSON.stringify({ attachmentFolderPath: "assets" }));
	fs.seed(path.join(SOURCE, ".obsidian/workspace.json"), JSON.stringify({ layout: "source" }));
	fs.seed(path.join(SOURCE, ".obsidian/plugins/configsync-hub/data.json"), JSON.stringify({ hubPath: HUB }));
}

function seedTarget(fs: MemoryFs): void {
	fs.seed(path.join(TARGET, ".obsidian/workspace.json"), JSON.stringify({ layout: "target" }));
	fs.seed(path.join(TARGET, ".obsidian/plugins/configsync-hub/data.json"), JSON.stringify({ hubPath: "" }));
}

function makeSettings() {
	const s = defaultSettings();
	s.hubPath = HUB;
	s.targets = [{ path: TARGET, name: "notes", enabled: true }];
	return s;
}

test("AC-01/AC-06：推送到 Hub 后同步到新库，工作区文件不受影响", async () => {
	const fs = new MemoryFs();
	seedSource(fs);
	seedTarget(fs);
	const s = makeSettings();
	const rules = buildRuleSet(s);

	const push = await pushToHub(fs, { hubPath: HUB, sourceVaultPath: SOURCE, rules, sourceVaultName: "master" }, new NullLogger());
	assert.equal(push.configVersion.split("-")[1], "1");
	const paths = push.manifest.files.map((f) => f.path);
	assert.ok(paths.includes("plugins/dataview/main.js"));
	assert.ok(paths.includes("plugins/dataview/data.json"));
	assert.ok(paths.includes("hotkeys.json"));
	assert.ok(!paths.includes("workspace.json"), "workspace.json 不应进入 Hub");
	assert.ok(!paths.includes("plugins/configsync-hub/data.json"), "插件自身配置不应进入 Hub");
	assert.ok(!paths.includes("app.json"), "app.json 默认关闭");

	// 插件版本号被写入 manifest
	const dv = push.manifest.files.find((f) => f.path === "plugins/dataview/manifest.json");
	assert.equal(dv?.pluginVersion, "1.2.3");

	const plan = await planSync(fs, { hubPath: HUB, targets: s.targets, rules, prune: false }, new NullLogger());
	const report = await applyPlan(fs, plan, { hubPath: HUB, backup: s.backup, dryRun: false, rules, logger: new NullLogger() });

	assert.equal(report.totals.success, 1);
	assert.equal(report.totals.failed, 0);
	assert.ok(fs.has(path.join(TARGET, ".obsidian/plugins/dataview/main.js")));
	assert.equal(
		fs.read(path.join(TARGET, ".obsidian/workspace.json")),
		JSON.stringify({ layout: "target" }),
		"workspace.json 必须保持原样"
	);
	assert.equal(
		fs.read(path.join(TARGET, ".obsidian/plugins/configsync-hub/data.json")),
		JSON.stringify({ hubPath: "" }),
		"本插件自身配置必须保持原样"
	);

	// 同步后状态为一致
	const plan2 = await planSync(fs, { hubPath: HUB, targets: s.targets, rules, prune: false }, new NullLogger());
	assert.equal(await vaultStatus(fs, TARGET, plan2), "consistent");
});

test("AC-02：增量同步只复制变更文件", async () => {
	const fs = new MemoryFs();
	seedSource(fs);
	seedTarget(fs);
	const s = makeSettings();
	const rules = buildRuleSet(s);

	await pushToHub(fs, { hubPath: HUB, sourceVaultPath: SOURCE, rules }, new NullLogger());
	const plan1 = await planSync(fs, { hubPath: HUB, targets: s.targets, rules, prune: false }, new NullLogger());
	await applyPlan(fs, plan1, { hubPath: HUB, backup: s.backup, dryRun: false, rules, logger: new NullLogger() });

	// 只改动一个插件配置后重新推送
	fs.seed(path.join(SOURCE, ".obsidian/plugins/dataview/data.json"), JSON.stringify({ path: "/changed" }));
	const push2 = await pushToHub(fs, { hubPath: HUB, sourceVaultPath: SOURCE, rules }, new NullLogger());
	assert.equal(push2.copied, 1, "应只复制 1 个变更文件");
	assert.equal(push2.configVersion.split("-")[1], "2");

	const plan2 = await planSync(fs, { hubPath: HUB, targets: s.targets, rules, prune: false }, new NullLogger());
	const vp = plan2.plans[0];
	assert.equal(vp.summary.update, 1, "目标库只应有 1 个更新");
	assert.equal(vp.summary.create, 0);
	const changed = vp.changes.filter((c) => c.action === "update").map((c) => c.path);
	assert.deepEqual(changed, ["plugins/dataview/data.json"]);
});

test("AC-05：排除规则生效", async () => {
	const fs = new MemoryFs();
	seedSource(fs);
	seedTarget(fs);
	const s = makeSettings();
	s.excludedPlugins = ["dataview"];
	const rules = buildRuleSet(s);

	await pushToHub(fs, { hubPath: HUB, sourceVaultPath: SOURCE, rules }, new NullLogger());
	const plan = await planSync(fs, { hubPath: HUB, targets: s.targets, rules, prune: false }, new NullLogger());
	await applyPlan(fs, plan, { hubPath: HUB, backup: s.backup, dryRun: false, rules, logger: new NullLogger() });

	assert.equal(fs.has(path.join(TARGET, ".obsidian/plugins/dataview/main.js")), false, "被排除的插件不应被写入");
	assert.equal(fs.has(path.join(TARGET, ".obsidian/plugins/templater/main.js")), true);
});

test("AC-03：单个库失败不影响其他库", async () => {
	const fs = new MemoryFs();
	seedSource(fs);
	seedTarget(fs);
	const good = "/vaults/good";
	fs.seed(path.join(good, ".obsidian/hotkeys.json"), "{}");
	const s = makeSettings();
	s.targets = [
		{ path: "/vaults/missing", name: "missing", enabled: true },
		{ path: good, name: "good", enabled: true },
	];
	const rules = buildRuleSet(s);
	await pushToHub(fs, { hubPath: HUB, sourceVaultPath: SOURCE, rules }, new NullLogger());

	const plan = await planSync(fs, { hubPath: HUB, targets: s.targets, rules, prune: false }, new NullLogger());
	const report = await applyPlan(fs, plan, { hubPath: HUB, backup: s.backup, dryRun: false, rules, logger: new NullLogger() });

	assert.equal(report.totals.failed, 1);
	assert.equal(report.totals.success, 1);
	const failed = report.results.find((r) => r.vaultPath === "/vaults/missing");
	assert.ok(failed?.error);
	assert.equal(fs.has(path.join(good, ".obsidian/plugins/dataview/main.js")), true);
});

test("AC-04：同步前自动备份，且可从备份恢复", async () => {
	const fs = new MemoryFs();
	seedSource(fs);
	seedTarget(fs);
	// 目标库预先存在一份将被覆盖的旧配置
	fs.seed(path.join(TARGET, ".obsidian/hotkeys.json"), JSON.stringify({ old: true }));

	const s = makeSettings();
	const rules = buildRuleSet(s);
	await pushToHub(fs, { hubPath: HUB, sourceVaultPath: SOURCE, rules }, new NullLogger());
	const plan = await planSync(fs, { hubPath: HUB, targets: s.targets, rules, prune: false }, new NullLogger());
	const report = await applyPlan(fs, plan, { hubPath: HUB, backup: s.backup, dryRun: false, rules, logger: new NullLogger() });

	const backups = await listBackups(fs, TARGET);
	assert.equal(backups.length, 1, "同步前应生成 1 份备份");
	const zipEntries = readZip(await fs.readFile(backups[0].absPath));
	const oldEntry = zipEntries.find((e) => e.name === "hotkeys.json");
	assert.equal(oldEntry?.data.toString("utf8"), JSON.stringify({ old: true }), "备份应包含覆盖前的旧内容");

	const res = await restoreBackup(fs, { vaultPath: TARGET, zipPath: backups[0].absPath, backupBefore: true });
	assert.ok(res.restored > 0);
	assert.equal(fs.read(path.join(TARGET, ".obsidian/hotkeys.json")), JSON.stringify({ old: true }), "恢复后应回到同步前状态");
	assert.equal((await listBackups(fs, TARGET)).length, 2, "恢复前本身也应先备份");
});

test("恢复时可选择删除备份之后新增的文件", async () => {
	const fs = new MemoryFs();
	seedSource(fs);
	seedTarget(fs);
	const s = makeSettings();
	const rules = buildRuleSet(s);
	await pushToHub(fs, { hubPath: HUB, sourceVaultPath: SOURCE, rules }, new NullLogger());
	const plan = await planSync(fs, { hubPath: HUB, targets: s.targets, rules, prune: false }, new NullLogger());
	await applyPlan(fs, plan, { hubPath: HUB, backup: s.backup, dryRun: false, rules, logger: new NullLogger() });
	const backups = await listBackups(fs, TARGET);
	assert.ok(fs.has(path.join(TARGET, ".obsidian/plugins/dataview/main.js")));

	await restoreBackup(fs, { vaultPath: TARGET, zipPath: backups[0].absPath, backupBefore: false, deleteExtraneous: true });
	assert.equal(fs.has(path.join(TARGET, ".obsidian/plugins/dataview/main.js")), false, "时间点还原应删除备份后新增的文件");
});

test("Dry-run 不写入任何文件", async () => {
	const fs = new MemoryFs();
	seedSource(fs);
	seedTarget(fs);
	const s = makeSettings();
	const rules = buildRuleSet(s);
	await pushToHub(fs, { hubPath: HUB, sourceVaultPath: SOURCE, rules }, new NullLogger());
	const plan = await planSync(fs, { hubPath: HUB, targets: s.targets, rules, prune: false }, new NullLogger());
	const report = await applyPlan(fs, plan, { hubPath: HUB, backup: s.backup, dryRun: true, rules, logger: new NullLogger() });
	assert.equal(report.results[0].status, "dry-run");
	assert.equal(fs.has(path.join(TARGET, ".obsidian/plugins/dataview/main.js")), false);
});

test("源库推送到 Hub 后，本库不应再被判定为落后（启动提醒不重复）", async () => {
	const fs = new MemoryFs();
	seedSource(fs);
	seedTarget(fs);
	const s = makeSettings();
	const rules = buildRuleSet(s);

	// 推送前：源库还没有任何同步记录
	assert.equal((await readVaultState(fs, SOURCE)).lastSyncVersion, undefined);

	const push = await pushToHub(fs, { hubPath: HUB, sourceVaultPath: SOURCE, rules, sourceVaultName: "master" }, new NullLogger());
	await markVaultSynced(fs, { vaultPath: SOURCE, configVersion: push.configVersion });

	const health = await checkHub(fs, HUB);
	assert.equal(health.ok, true);
	const hubVersion = health.manifest?.configVersion ?? "";

	// 启动检查的第一个条件：本库已记录在这一版上 → 不提醒
	const state = await readVaultState(fs, SOURCE);
	assert.equal(state.lastSyncVersion, hubVersion, "推送后源库自身必须被标记为该版本");

	// 再推送一次，版本推进后状态也被推进
	fs.seed(path.join(SOURCE, ".obsidian/hotkeys.json"), JSON.stringify({ a: 2 }));
	const push2 = await pushToHub(fs, { hubPath: HUB, sourceVaultPath: SOURCE, rules, sourceVaultName: "master" }, new NullLogger());
	await markVaultSynced(fs, { vaultPath: SOURCE, configVersion: push2.configVersion });
	assert.notEqual(push2.configVersion, push.configVersion);
	assert.equal((await readVaultState(fs, SOURCE)).lastSyncVersion, push2.configVersion);

	// 未被标记的目标库仍然应被判定为落后
	const plan = await planSync(fs, { hubPath: HUB, targets: s.targets, rules, prune: false }, new NullLogger());
	assert.equal(await vaultStatus(fs, TARGET, plan), "behind");
});

test("目标库拉取后记录版本，再次检查为一致", async () => {
	const fs = new MemoryFs();
	seedSource(fs);
	seedTarget(fs);
	const s = makeSettings();
	const rules = buildRuleSet(s);
	await pushToHub(fs, { hubPath: HUB, sourceVaultPath: SOURCE, rules, sourceVaultName: "master" }, new NullLogger());

	const plan = await planSync(fs, { hubPath: HUB, targets: s.targets, rules, prune: false }, new NullLogger());
	await applyPlan(fs, plan, { hubPath: HUB, backup: s.backup, dryRun: false, rules, logger: new NullLogger() });

	const health = await checkHub(fs, HUB);
	assert.equal((await readVaultState(fs, TARGET)).lastSyncVersion, health.manifest?.configVersion);
	assert.equal(await vaultStatus(fs, TARGET, await planSync(fs, { hubPath: HUB, targets: s.targets, rules, prune: false }, new NullLogger())), "consistent");
});

test("Hub manifest 历史清理：只删 manifest-*.json，保留最近 N 份", async () => {
	const fs = new MemoryFs();
	const dir = path.join(HUB, "backups");
	for (let i = 1; i <= 5; i++) fs.seed(path.join(dir, `manifest-2026.01.0${i}-1.json`), "{}");
	fs.seed(path.join(dir, "notes.txt"), "keep me");

	assert.equal(await pruneHubManifestBackups(fs, HUB, 0), 0, "keep=0 时不做任何清理");
	assert.equal(await pruneHubManifestBackups(fs, HUB, 2), 3);
	const names = await fs.readdir(dir);
	assert.equal(names.filter((n) => n.startsWith("manifest-") && n.endsWith(".json")).length, 2);
	assert.ok(names.includes("notes.txt"), "非 manifest 文件不能被删除");
	assert.ok(fs.has(path.join(dir, "manifest-2026.01.04-1.json")));
	assert.ok(fs.has(path.join(dir, "manifest-2026.01.05-1.json")));
});

test("Hub 健康检查", async () => {
	const fs = new MemoryFs();
	const empty = await checkHub(fs, HUB);
	assert.equal(empty.ok, false);

	seedSource(fs);
	const s = makeSettings();
	const rules = buildRuleSet(s);
	await pushToHub(fs, { hubPath: HUB, sourceVaultPath: SOURCE, rules }, new NullLogger());
	const ok = await checkHub(fs, HUB);
	assert.equal(ok.ok, true);
	assert.equal(ok.manifest?.files.length, 8);
});

test("T06：单个 Hub 文件缺失时该库部分成功，其余文件继续写入", async () => {
	const fs = new MemoryFs();
	seedSource(fs);
	seedTarget(fs);
	const s = makeSettings();
	const rules = buildRuleSet(s);
	await pushToHub(fs, { hubPath: HUB, sourceVaultPath: SOURCE, rules }, new NullLogger());

	// 删掉 Hub 里一个文件，让对应写入失败
	await fs.remove(path.join(HUB, "config/plugins/templater/main.js"));

	const plan = await planSync(fs, { hubPath: HUB, targets: s.targets, rules, prune: false }, new NullLogger());
	const report = await applyPlan(fs, plan, { hubPath: HUB, backup: s.backup, dryRun: false, rules, logger: new NullLogger() });

	const res = report.results[0];
	assert.equal(res.status, "partial");
	assert.ok(res.written > 0, "其他文件应继续写入");
	assert.ok(res.failedFiles?.some((f) => f.path === "plugins/templater/main.js"));
	assert.equal(report.totals.failed, 1);
	assert.equal(fs.has(path.join(TARGET, ".obsidian/plugins/templater/main.js")), false);
	assert.equal(fs.has(path.join(TARGET, ".obsidian/hotkeys.json")), true, "无关文件不应被拖累");
	const state = await readVaultState(fs, TARGET);
	assert.equal(state.lastSyncVersion, undefined, "部分成功不应标记为该版本已同步");
});

test("T06：删除失败会记入失败明细而不是静默成功", async () => {
	class DeleteFailFs extends MemoryFs {
		failRemove: string | null = null;
		async remove(p: string): Promise<void> {
			if (this.failRemove && p === this.failRemove) throw new Error("EACCES");
			return super.remove(p);
		}
	}
	const fs = new DeleteFailFs();
	seedSource(fs);
	seedTarget(fs);
	fs.seed(path.join(TARGET, ".obsidian/snippets/old.css"), ".old{}");
	const s = makeSettings();
	const rules = buildRuleSet(s);
	await pushToHub(fs, { hubPath: HUB, sourceVaultPath: SOURCE, rules }, new NullLogger());

	const plan = await planSync(fs, { hubPath: HUB, targets: s.targets, rules, prune: true }, new NullLogger());
	fs.failRemove = path.join(TARGET, ".obsidian/snippets/old.css");
	const report = await applyPlan(fs, plan, { hubPath: HUB, backup: s.backup, dryRun: false, rules, logger: new NullLogger() });

	const res = report.results[0];
	assert.equal(res.status, "partial");
	assert.ok(res.failedFiles?.some((f) => f.path === "snippets/old.css"));
	assert.equal(fs.has(path.join(TARGET, ".obsidian/snippets/old.css")), true);
});

test("T07：内容未变时推送不推进版本也不归档；有变更才递增", async () => {
	const fs = new MemoryFs();
	seedSource(fs);
	const s = makeSettings();
	const rules = buildRuleSet(s);
	assert.equal(defaultSettings().hubManifestAutoPrune, true, "默认应开启历史自动清理");

	const p1 = await pushToHub(fs, { hubPath: HUB, sourceVaultPath: SOURCE, rules }, new NullLogger());
	assert.equal(p1.configVersion.split("-")[1], "1");
	assert.equal(await countHubManifestBackups(fs, HUB), 0);

	const p2 = await pushToHub(fs, { hubPath: HUB, sourceVaultPath: SOURCE, rules }, new NullLogger());
	assert.equal(p2.configVersion, p1.configVersion, "内容未变不应推进版本");
	assert.equal(p2.copied, 0);
	assert.equal(await countHubManifestBackups(fs, HUB), 0, "内容未变不应归档旧 manifest");

	fs.seed(path.join(SOURCE, ".obsidian/hotkeys.json"), JSON.stringify({ a: 2 }));
	const p3 = await pushToHub(fs, { hubPath: HUB, sourceVaultPath: SOURCE, rules }, new NullLogger());
	assert.notEqual(p3.configVersion, p1.configVersion);
	assert.equal(await countHubManifestBackups(fs, HUB), 1);
});

test("T08：推送复用上一版 manifest 指纹，未变更文件不再读盘", async () => {
	class FailingReadFs extends MemoryFs {
		failPath: string | null = null;
		async readFile(p: string): Promise<Buffer> {
			if (this.failPath && p === this.failPath) throw new Error("EACCES");
			return super.readFile(p);
		}
	}
	const fs = new FailingReadFs();
	seedSource(fs);
	const s = makeSettings();
	const rules = buildRuleSet(s);
	const p1 = await pushToHub(fs, { hubPath: HUB, sourceVaultPath: SOURCE, rules }, new NullLogger());
	// 第二次推送时把源库某个未变更文件设为“读不了”：命中指纹快速通道就不该去读它
	fs.failPath = path.join(SOURCE, ".obsidian/hotkeys.json");
	const p2 = await pushToHub(fs, { hubPath: HUB, sourceVaultPath: SOURCE, rules }, new NullLogger());
	assert.equal(p2.configVersion, p1.configVersion);
	assert.equal(p2.copied, 0);
});

test("T14：核心错误携带可翻译错误码", async () => {
	const fs = new MemoryFs();
	seedSource(fs);
	const s = makeSettings();
	const rules = buildRuleSet(s);
	await assert.rejects(
		() => pushToHub(fs, { hubPath: "", sourceVaultPath: SOURCE, rules }, new NullLogger()),
		(e: unknown) => e instanceof ConfigSyncError && e.code === "err.hubNotSet"
	);
	await assert.rejects(
		() => planSync(fs, { hubPath: "/empty-hub", targets: s.targets, rules, prune: false }, new NullLogger()),
		(e: unknown) => e instanceof ConfigSyncError && e.code === "err.manifestInvalid"
	);
	const health = await checkHub(fs, "/empty-hub");
	assert.equal(health.key, "hub.health.dirMissing");
});

test("T20：planSync 按目标库 overrides 生成该库变更", async () => {
	const fs = new MemoryFs();
	seedSource(fs);
	seedTarget(fs);
	const s = makeSettings();
	const rules = buildRuleSet(s);
	await pushToHub(fs, { hubPath: HUB, sourceVaultPath: SOURCE, rules }, new NullLogger());

	s.targets[0].overrides = {
		categories: { snippets: false },
		excludedPlugins: ["dataview"],
		excludedPaths: ["themes/**"],
	};
	const plan = await planSync(
		fs,
		{ hubPath: HUB, targets: s.targets, rules, prune: false, settings: s },
		new NullLogger()
	);
	const vp = plan.plans[0];
	const paths = vp.changes.filter((c) => c.action !== "skip").map((c) => c.path);
	assert.ok(!paths.some((p) => p.startsWith("plugins/dataview/")), "按库排除的插件不应进入该库计划");
	assert.ok(!paths.some((p) => p.startsWith("snippets/")), "按库关闭的类别不应进入该库计划");
	assert.ok(!paths.some((p) => p.startsWith("themes/")), "按库排除的路径不应进入该库计划");
	assert.ok(paths.includes("plugins/templater/main.js"));
	assert.ok(paths.includes("hotkeys.json"));
});

test("T25：目标库插件版本更高时标记降级，开启跳过后不动该插件", async () => {
	const fs = new MemoryFs();
	seedSource(fs);
	seedTarget(fs);
	const s = makeSettings();
	const rules = buildRuleSet(s);
	await pushToHub(fs, { hubPath: HUB, sourceVaultPath: SOURCE, rules }, new NullLogger());
	// 目标库已安装比 Hub 更新的 dataview
	fs.seed(
		path.join(TARGET, ".obsidian/plugins/dataview/manifest.json"),
		JSON.stringify({ id: "dataview", version: "9.9.9" })
	);

	const plan = await planSync(
		fs,
		{ hubPath: HUB, targets: s.targets, rules, prune: true, settings: s },
		new NullLogger()
	);
	const vp = plan.plans[0];
	const diff = vp.pluginDiffs?.find((d) => d.pluginId === "dataview");
	assert.equal(diff?.direction, "downgrade");
	assert.equal(diff?.hubVersion, "1.2.3");
	assert.equal(diff?.localVersion, "9.9.9");
	assert.equal(vp.skippedPlugins, undefined);
	assert.ok(vp.changes.some((c) => c.path === "plugins/dataview/main.js" && c.action !== "skip"));

	s.skipPluginDowngrade = true;
	const plan2 = await planSync(
		fs,
		{ hubPath: HUB, targets: s.targets, rules, prune: true, settings: s },
		new NullLogger()
	);
	const vp2 = plan2.plans[0];
	assert.deepEqual(vp2.skippedPlugins, ["dataview"]);
	assert.ok(!vp2.changes.some((c) => c.path.startsWith("plugins/dataview/")), "跳过的插件绝不能产生创建/更新/删除");
	assert.ok(vp2.changes.some((c) => c.path === "plugins/templater/main.js"));
});
