/**
 * 同步引擎：扫描、推送到 Hub、生成计划、执行计划。
 *
 * 只依赖 FsApi 抽象，不依赖任何 Obsidian API（NFR-04 / NFR-05）。
 */

import * as path from "path";
import { FsApi, readJson, writeJson } from "./fs";
import { sha256 } from "./hash";
import { hubBackupDir, hubConfigDir, OBSIDIAN_DIR, relToAbs, SELF_DIR_LIST, vaultConfigDir, vaultStatePath } from "./paths";
import { createManifest, loadHubManifest, manifestPluginVersions, manifestToMap, saveHubManifest } from "./manifest";
import { LocalFileInfo, PlannedFile, PlanSummary, planVault, VaultPlan } from "./planner";
import { createVaultBackup, pruneBackups } from "./backup";
import { Logger, NullLogger } from "./logger";
import { BackupPolicy, ConfigSyncSettings, FileEntry, FileFingerprint, HubManifest, VaultSyncState, VaultTarget } from "./types";
import { buildRuleSet, normalizeRel, pluginIdOf, RuleSet } from "./rules";
import { ConfigSyncError, csError } from "./errors";
import { diffPluginVersions, PluginVersionDiff } from "./pluginVersions";

/* ------------------------------ 扫描 ------------------------------ */

export interface ScanResult {
	/** 相对路径 → 本地文件信息 */
	info: Map<string, LocalFileInfo>;
	/** 可直接写入 manifest 的条目 */
	entries: FileEntry[];
}

/** 递归扫描某个 `.obsidian` 目录，只保留规则允许同步的文件 */
export async function scanConfigDir(
	fs: FsApi,
	dir: string,
	rules: RuleSet,
	known?: Record<string, FileFingerprint>,
	logger: Logger = new NullLogger()
): Promise<ScanResult> {
	const info = new Map<string, LocalFileInfo>();
	const entries: FileEntry[] = [];

	const walk = async (current: string, prefix: string): Promise<void> => {
		let names: string[];
		try {
			names = await fs.readdir(current);
		} catch (e) {
			logger.warn(`无法读取目录 ${current}: ${String(e)}`);
			return;
		}
		for (const name of names) {
			const abs = path.join(current, name);
			const rel = normalizeRel(prefix ? `${prefix}/${name}` : name);
			const st = await fs.stat(abs);
			if (!st) continue;
			if (st.isDirectory) {
				if (SELF_DIR_LIST.indexOf(name) >= 0 || name === ".git" || name === "node_modules") continue;
				await walk(abs, rel);
				continue;
			}
			if (!st.isFile) continue;
			if (!rules.isSynced(rel)) continue;

			const prior = known ? known[rel] : undefined;
			let hash: string;
			// manifest 里的 mtime 是 ISO 字符串（毫秒精度，可能被截断小数），
			// 两种取整都算命中快速通道（T08）
			if (prior && prior.s === st.size && (prior.m === st.mtimeMs || prior.m === Math.trunc(st.mtimeMs))) {
				hash = prior.h;
			} else {
				const data = await fs.readFile(abs);
				hash = await sha256(data);
			}
			info.set(rel, { h: hash, s: st.size, m: st.mtimeMs });
			entries.push({
				path: rel,
				sha256: hash,
				size: st.size,
				mtime: new Date(st.mtimeMs).toISOString(),
			});
		}
	};

	await walk(dir, "");
	entries.sort((a, b) => a.path.localeCompare(b.path));
	return { info, entries };
}

/** 为 plugins/<id>/manifest.json 补上插件版本号 */
export async function annotatePluginVersions(fs: FsApi, hubDir: string, entries: FileEntry[]): Promise<void> {
	for (const e of entries) {
		const m = /^plugins\/([^/]+)\/manifest\.json$/.exec(e.path);
		if (!m) continue;
		try {
			const raw = await fs.readFile(relToAbs(hubDir, e.path));
			const json = JSON.parse(raw.toString("utf8")) as { version?: string };
			if (json.version) e.pluginVersion = json.version;
		} catch {
			/* 忽略解析失败 */
		}
	}
}

/* --------------------------- 推送到 Hub --------------------------- */

export interface PushResult {
	manifest: HubManifest;
	copied: number;
	skipped: number;
	configVersion: string;
}

function manifestFingerprints(manifest: HubManifest): Record<string, FileFingerprint> {
	const out: Record<string, FileFingerprint> = {};
	for (const f of manifest.files) {
		out[f.path] = { h: f.sha256, s: f.size, m: Date.parse(f.mtime) || 0 };
	}
	return out;
}

/** 判断两次扫描的文件集合（路径 + 内容哈希）是否完全一致 */
function isSameManifestContent(prevFiles: FileEntry[], nextEntries: FileEntry[]): boolean {
	if (prevFiles.length !== nextEntries.length) return false;
	const prev = new Map<string, string>();
	for (const f of prevFiles) prev.set(f.path, f.sha256);
	for (const f of nextEntries) {
		if (prev.get(f.path) !== f.sha256) return false;
	}
	return true;
}

export async function pushToHub(
	fs: FsApi,
	opts: { hubPath: string; sourceVaultPath: string; rules: RuleSet; sourceVaultName?: string; now?: Date },
	logger: Logger = new NullLogger()
): Promise<PushResult> {
	const { hubPath, sourceVaultPath, rules } = opts;
	if (!hubPath) throw csError("err.hubNotSet", "未设置 Hub 目录");
	const sourceDir = vaultConfigDir(sourceVaultPath);
	if (!(await fs.exists(sourceDir))) {
		throw csError("err.sourceNoConfig", `源库没有 ${OBSIDIAN_DIR} 目录：${sourceVaultPath}`, { path: sourceVaultPath });
	}

	await fs.mkdirp(hubPath);
	const configDir = hubConfigDir(hubPath);
	await fs.mkdirp(configDir);

	const prev = await loadHubManifest(fs, hubPath);
	const prevMap = prev ? manifestToMap(prev) : new Map<string, FileEntry>();

	// 用上一版 manifest 的指纹走 size+mtime 快速通道，避免每次推送全量哈希（T08）
	const known = prev ? manifestFingerprints(prev) : undefined;
	const scan = await scanConfigDir(fs, sourceDir, rules, known, logger);
	const contentUnchanged = prev ? isSameManifestContent(prev.files, scan.entries) : false;

	let copied = 0;
	let skipped = 0;
	for (const entry of scan.entries) {
		const prevEntry = prevMap.get(entry.path);
		const dest = relToAbs(configDir, entry.path);
		const destExists = await fs.exists(dest);
		if (prevEntry && prevEntry.sha256 === entry.sha256 && destExists) {
			skipped++;
			continue;
		}
		const data = await fs.readFile(relToAbs(sourceDir, entry.path));
		await fs.mkdirp(path.dirname(dest));
		await fs.writeFileAtomic(dest, data);
		copied++;
	}

	if (prev && contentUnchanged) {
		// 内容与上一版完全一致：不推进版本、不归档旧 manifest，避免空版本膨胀（T07）
		logger.info(`内容未变化（${scan.entries.length} 个文件），保持版本 ${prev.configVersion}`);
		return { manifest: prev, copied, skipped, configVersion: prev.configVersion };
	}

	await annotatePluginVersions(fs, configDir, scan.entries);

	const manifest = createManifest(scan.entries, opts.sourceVaultName ?? path.basename(sourceVaultPath), prev?.configVersion, opts.now);
	await saveHubManifest(fs, hubPath, manifest);

	// 保留 manifest 历史，便于追溯 Hub 版本
	if (prev) {
		try {
			await fs.mkdirp(hubBackupDir(hubPath));
			await writeJson(fs, path.join(hubBackupDir(hubPath), `manifest-${prev.configVersion}.json`), prev);
		} catch {
			/* 历史归档失败不影响主流程 */
		}
	}

	logger.info(`已推送 ${copied} 个文件到 Hub，跳过 ${skipped} 个未变更文件，版本 ${manifest.configVersion}`);
	return { manifest, copied, skipped, configVersion: manifest.configVersion };
}

/**
 * 清理 Hub/backups 里的历史 manifest 快照，只保留最近 keep 份。
 *
 * 这里只删除本插件生成的 `manifest-*.json`，不会影响 config/ 目录或当前
 * manifest.json；keep <= 0 表示不清理。
 */
export async function pruneHubManifestBackups(
	fs: FsApi,
	hubPath: string,
	keep: number,
	logger: Logger = new NullLogger()
): Promise<number> {
	if (keep <= 0) return 0;
	const dir = hubBackupDir(hubPath);
	if (!(await fs.exists(dir))) return 0;
	let names: string[];
	try {
		names = await fs.readdir(dir);
	} catch (e) {
		logger.warn(`无法读取 Hub 历史目录 ${dir}: ${String(e)}`);
		return 0;
	}
	const items: { abs: string; mtimeMs: number }[] = [];
	for (const name of names) {
		if (!name.startsWith("manifest-") || !name.endsWith(".json")) continue;
		const abs = path.join(dir, name);
		const st = await fs.stat(abs);
		if (st && st.isFile) items.push({ abs, mtimeMs: st.mtimeMs });
	}
	items.sort((a, b) => b.mtimeMs - a.mtimeMs || a.abs.localeCompare(b.abs));
	let removed = 0;
	for (const item of items.slice(keep)) {
		try {
			await fs.remove(item.abs);
			removed++;
		} catch (e) {
			logger.warn(`清理历史 manifest 失败 ${item.abs}: ${String(e)}`);
		}
	}
	return removed;
}

/** 统计 Hub/backups 里历史 manifest 的份数（用于超出保护上限时的兜底清理） */
export async function countHubManifestBackups(fs: FsApi, hubPath: string): Promise<number> {
	const dir = hubBackupDir(hubPath);
	if (!(await fs.exists(dir))) return 0;
	let names: string[];
	try {
		names = await fs.readdir(dir);
	} catch {
		return 0;
	}
	let count = 0;
	for (const name of names) {
		if (!name.startsWith("manifest-") || !name.endsWith(".json")) continue;
		const st = await fs.stat(path.join(dir, name));
		if (st && st.isFile) count++;
	}
	return count;
}

/* ---------------------------- 生成计划 ---------------------------- */

export interface SyncPlan {
	configVersion: string;
	hubFiles: Map<string, FileEntry>;
	plans: VaultPlan[];
	manifest: HubManifest;
}

export interface PlanSyncOptions {
	hubPath: string;
	targets: VaultTarget[];
	/** 全局规则；未传 settings 时所有目标库都用它 */
	rules: RuleSet;
	prune: boolean;
	/** 传入设置后按 target.overrides 生成按库规则，并做插件版本比对（T20/T25） */
	settings?: ConfigSyncSettings;
}

/** 读取目标库已安装插件的版本（plugins/<id>/manifest.json 的 version 字段） */
async function readTargetPluginVersions(fs: FsApi, configDir: string, ids: string[]): Promise<Record<string, string>> {
	const out: Record<string, string> = {};
	for (const id of ids) {
		try {
			const p = relToAbs(configDir, `plugins/${id}/manifest.json`);
			if (!(await fs.exists(p))) continue;
			const json = JSON.parse((await fs.readFile(p)).toString("utf8")) as { version?: unknown };
			if (typeof json.version === "string" && json.version) out[id] = json.version;
		} catch {
			/* 单个插件 manifest 读失败不影响计划 */
		}
	}
	return out;
}

export async function planSync(fs: FsApi, opts: PlanSyncOptions, logger: Logger = new NullLogger()): Promise<SyncPlan> {
	const manifest = await loadHubManifest(fs, opts.hubPath);
	if (!manifest) throw csError("err.manifestInvalid", "Hub 中没有有效的 manifest.json，请先初始化 Hub");

	const allHubFiles = new Map<string, FileEntry>();
	for (const f of manifest.files) allHubFiles.set(f.path, f);
	const hubPluginVersions = manifestPluginVersions(manifest);

	const plans: VaultPlan[] = [];
	for (const target of opts.targets) {
		if (!target.enabled) continue;
		const configDir = vaultConfigDir(target.path);
		if (!(await fs.exists(target.path)) || !(await fs.exists(configDir))) {
			plans.push({
				vaultPath: target.path,
				vaultName: target.name,
				changes: [],
				summary: { create: 0, update: 0, delete: 0, skip: 0, bytes: 0 },
				error: "err.vaultNotObsidian",
			});
			continue;
		}
		// T20：按目标库 overrides 生成该库自己的规则
		const targetRules = opts.settings ? buildRuleSet(opts.settings, target.overrides) : opts.rules;
		const state = (await readJson<VaultSyncState>(fs, vaultStatePath(target.path))) ?? { fileFingerprints: {} };
		const scan = await scanConfigDir(fs, configDir, targetRules, state.fileFingerprints, logger);
		let localMap: Map<string, LocalFileInfo> = new Map(scan.info);
		let targetHubFiles = new Map<string, FileEntry>();
		for (const [rel, entry] of allHubFiles) {
			if (targetRules.isSynced(rel)) targetHubFiles.set(rel, entry);
		}

		// T25：比较插件版本，目标库版本更高时警告，必要时跳过该插件
		const relevantHubVersions: Record<string, string> = {};
		for (const id of Object.keys(hubPluginVersions)) {
			if (targetRules.isSynced(`plugins/${id}/manifest.json`)) relevantHubVersions[id] = hubPluginVersions[id];
		}
		let pluginDiffs: PluginVersionDiff[] = [];
		if (Object.keys(relevantHubVersions).length) {
			const localVersions = await readTargetPluginVersions(fs, configDir, Object.keys(relevantHubVersions));
			pluginDiffs = diffPluginVersions(relevantHubVersions, localVersions);
		}
		const downgradeIds = new Set(pluginDiffs.filter((d) => d.direction === "downgrade").map((d) => d.pluginId));
		const skipIds = opts.settings?.skipPluginDowngrade ? downgradeIds : new Set<string>();
		if (skipIds.size) {
			const keepPath = (rel: string): boolean => {
				const id = pluginIdOf(rel);
				return !id || !skipIds.has(id);
			};
			targetHubFiles = new Map([...targetHubFiles].filter(([rel]) => keepPath(rel)));
			localMap = new Map([...localMap].filter(([rel]) => keepPath(rel)));
		}

		const vp = planVault(target.path, target.name, targetHubFiles, localMap, { prune: opts.prune });
		if (pluginDiffs.length) vp.pluginDiffs = pluginDiffs;
		if (skipIds.size) vp.skippedPlugins = [...skipIds].sort();
		plans.push(vp);
	}
	return { configVersion: manifest.configVersion, hubFiles: allHubFiles, plans, manifest };
}

/* ---------------------------- 执行计划 ---------------------------- */

export type VaultResultStatus = "success" | "failed" | "skipped" | "dry-run" | "partial";

export interface FileFailure {
	path: string;
	error: string;
	/** 可翻译错误码与参数（T14） */
	code?: string;
	params?: Record<string, string>;
}

function describeError(e: unknown): { message: string; code?: string; params?: Record<string, string> } {
	if (e instanceof ConfigSyncError) return { message: e.message, code: e.code, params: e.params };
	return { message: e instanceof Error ? e.message : String(e) };
}

export interface VaultResult {
	vaultPath: string;
	vaultName: string;
	status: VaultResultStatus;
	summary: PlanSummary;
	error?: string;
	errorCode?: string;
	errorParams?: Record<string, string>;
	backupPath?: string | null;
	written: number;
	/** 逐文件失败明细（部分成功 / 失败时提供，T06） */
	failedFiles?: FileFailure[];
}

export interface SyncReport {
	startedAt: string;
	finishedAt: string;
	durationMs: number;
	configVersion: string;
	dryRun: boolean;
	results: VaultResult[];
	totals: { success: number; failed: number; skipped: number; filesWritten: number };
}

export interface ApplyOptions {
	hubPath: string;
	backup: BackupPolicy;
	dryRun: boolean;
	rules: RuleSet;
	logger?: Logger;
}

export async function applyPlan(fs: FsApi, plan: SyncPlan, opts: ApplyOptions): Promise<SyncReport> {
	const logger = opts.logger ?? new NullLogger();
	const startedAt = new Date();
	const startMs = startedAt.getTime();
	const results: VaultResult[] = [];
	const hubDir = hubConfigDir(opts.hubPath);

	for (const vp of plan.plans) {
		const summary = vp.summary;
		const toWrite = summary.create + summary.update;
		const toDelete = summary.delete;

		if (vp.error) {
			results.push({
				vaultPath: vp.vaultPath,
				vaultName: vp.vaultName,
				status: "failed",
				summary,
				error: vp.error,
				errorCode: vp.error,
				written: 0,
			});
			logger.error(`[${vp.vaultName}] ${vp.error}`);
			continue;
		}

		if (toWrite === 0 && toDelete === 0) {
			results.push({ vaultPath: vp.vaultPath, vaultName: vp.vaultName, status: "skipped", summary, written: 0 });
			logger.info(`[${vp.vaultName}] 无需同步（${summary.skip} 个文件一致）`);
			continue;
		}

		if (opts.dryRun) {
			results.push({ vaultPath: vp.vaultPath, vaultName: vp.vaultName, status: "dry-run", summary, written: 0 });
			continue;
		}

		const configDir = vaultConfigDir(vp.vaultPath);
		const affected = vp.changes.filter((c) => c.action !== "skip").map((c) => c.path);

		let backupPath: string | null = null;
		try {
			if (opts.backup.enabled) {
				backupPath = await createVaultBackup(fs, {
					vaultPath: vp.vaultPath,
					scope: opts.backup.scope,
					affected,
					rules: opts.rules,
					label: "auto",
					configVersion: plan.configVersion,
				});
				if (backupPath) logger.info(`[${vp.vaultName}] 已备份：${backupPath}`);
			}
		} catch (e) {
			const info = describeError(e);
			const message = `备份失败：${info.message}`;
			results.push({
				vaultPath: vp.vaultPath,
				vaultName: vp.vaultName,
				status: "failed",
				summary,
				error: message,
				errorCode: "err.backupFailed",
				errorParams: { detail: info.message },
				written: 0,
			});
			logger.error(`[${vp.vaultName}] ${message}`);
			continue;
		}

		// 单文件失败不拖垮整库：逐个文件隔离，结束后汇总为 partial / failed（T06）
		const failedFiles: FileFailure[] = [];
		const applied: PlannedFile[] = [];
		let written = 0;
		for (const change of vp.changes) {
			if (change.action === "skip") continue;
			try {
				const abs = relToAbs(configDir, change.path);
				if (change.action === "delete") {
					await fs.remove(abs);
				} else {
					const data = await fs.readFile(relToAbs(hubDir, change.path));
					await fs.mkdirp(path.dirname(abs));
					await fs.writeFileAtomic(abs, data);
				}
				written++;
				applied.push(change);
				if (change.action !== "delete") {
					logger.debug(`[${vp.vaultName}] ${change.action === "create" ? "新增" : "更新"} ${change.path}`);
				}
			} catch (e) {
				const info = describeError(e);
				failedFiles.push({
					path: change.path,
					error: info.message,
					...(info.code ? { code: info.code } : {}),
					...(info.params ? { params: info.params } : {}),
				});
				logger.warn(`[${vp.vaultName}] ${change.action === "delete" ? "删除" : "写入"}失败 ${change.path}: ${info.message}`);
			}
		}

		const complete = failedFiles.length === 0;
		try {
			await updateVaultState(fs, vp.vaultPath, applied, plan, complete);
		} catch (e) {
			const info = describeError(e);
			failedFiles.push({
				path: "configsync-hub/state.json",
				error: `写入状态文件失败：${info.message}`,
				code: "err.stateWriteFailed",
				params: { detail: info.message },
			});
			logger.warn(`[${vp.vaultName}] 写入状态文件失败 ${info.message}`);
		}

		if (opts.backup.enabled) {
			try {
				await pruneBackups(fs, vp.vaultPath, opts.backup.keep);
			} catch (e) {
				logger.warn(`[${vp.vaultName}] 清理旧备份失败：${String(e)}`);
			}
		}

		const status: VaultResultStatus = failedFiles.length === 0 ? "success" : written > 0 ? "partial" : "failed";
		results.push({
			vaultPath: vp.vaultPath,
			vaultName: vp.vaultName,
			status,
			summary,
			written,
			...(backupPath !== null ? { backupPath } : {}),
			...(failedFiles.length ? { failedFiles } : {}),
		});
		if (failedFiles.length) {
			logger.error(`[${vp.vaultName}] 同步未完全成功：${failedFiles.length} 个文件失败，成功 ${written} 个`);
		} else {
			logger.info(`[${vp.vaultName}] 同步完成：新增 ${summary.create}、更新 ${summary.update}、删除 ${summary.delete}`);
		}
	}

	const finishedAt = new Date();
	const totals = { success: 0, failed: 0, skipped: 0, filesWritten: 0 };
	for (const r of results) {
		if (r.status === "success") totals.success++;
		else if (r.status === "failed" || r.status === "partial") totals.failed++;
		else if (r.status === "skipped") totals.skipped++;
		totals.filesWritten += r.written;
	}

	return {
		startedAt: startedAt.toISOString(),
		finishedAt: finishedAt.toISOString(),
		durationMs: finishedAt.getTime() - startMs,
		configVersion: plan.configVersion,
		dryRun: opts.dryRun,
		results,
		totals,
	};
}

async function updateVaultState(
	fs: FsApi,
	vaultPath: string,
	applied: PlannedFile[],
	plan: SyncPlan,
	complete: boolean
): Promise<void> {
	if (!applied.length && !complete) return;
	const statePath = vaultStatePath(vaultPath);
	const state: VaultSyncState =
		(await readJson<VaultSyncState>(fs, statePath)) ?? { fileFingerprints: {} };
	const configDir = vaultConfigDir(vaultPath);

	for (const change of applied) {
		if (change.action === "delete") {
			delete state.fileFingerprints[change.path];
			continue;
		}
		const entry = plan.hubFiles.get(change.path);
		if (!entry) continue;

		// 指纹里的 size/mtime 必须记为「本地文件的真实值」，
		// 否则下次比对时快速通道（size+mtime 命中即跳过哈希）永远不生效。
		let size = entry.size;
		let mtimeMs = Date.parse(entry.mtime) || 0;
		const st = await fs.stat(relToAbs(configDir, change.path));
		if (st) {
			size = st.size;
			mtimeMs = st.mtimeMs;
		}
		state.fileFingerprints[change.path] = { h: entry.sha256, s: size, m: mtimeMs };
	}

	state.lastSyncAt = new Date().toISOString();
	if (complete) state.lastSyncVersion = plan.configVersion;
	await fs.mkdirp(path.dirname(statePath));
	await writeJson(fs, statePath, state);
}

/** 读取某个 vault 的同步状态（不存在时返回空状态） */
export async function readVaultState(fs: FsApi, vaultPath: string): Promise<VaultSyncState> {
	return (await readJson<VaultSyncState>(fs, vaultStatePath(vaultPath))) ?? { fileFingerprints: {} };
}

/**
 * 把某个 vault 标记为「已处于指定版本」。
 *
 * 用于当前库推送到 Hub 之后：源库本身就是这一版的来源，如果不更新它自己的
 * state.json，启动检查会拿「Hub 版本 > 本库记录版本」判定本库落后并反复弹提醒。
 */
export async function markVaultSynced(
	fs: FsApi,
	opts: { vaultPath: string; configVersion: string },
	logger: Logger = new NullLogger()
): Promise<void> {
	const statePath = vaultStatePath(opts.vaultPath);
	const state = await readVaultState(fs, opts.vaultPath);
	state.lastSyncAt = new Date().toISOString();
	state.lastSyncVersion = opts.configVersion;
	try {
		await fs.mkdirp(path.dirname(statePath));
		await writeJson(fs, statePath, state);
	} catch (e) {
		logger.warn(`写入状态文件失败 ${statePath}: ${String(e)}`);
	}
}

/* --------------------------- Hub 健康检查 --------------------------- */

export interface HubHealth {
	ok: boolean;
	level: "ok" | "warn" | "error";
	message: string;
	/** 可翻译消息键与参数（T14） */
	key: string;
	params?: Record<string, string>;
	manifest?: HubManifest;
}

export async function checkHub(fs: FsApi, hubPath: string): Promise<HubHealth> {
	if (!hubPath) {
		return { ok: false, level: "error", message: "尚未设置 Hub 目录", key: "hub.health.noHub" };
	}
	if (!(await fs.exists(hubPath))) {
		return {
			ok: false,
			level: "error",
			message: `Hub 目录不存在：${hubPath}`,
			key: "hub.health.dirMissing",
			params: { path: hubPath },
		};
	}

	const manifest = await loadHubManifest(fs, hubPath);
	if (!manifest) {
		const hasConfig = await fs.exists(hubConfigDir(hubPath));
		return {
			ok: false,
			level: hasConfig ? "warn" : "error",
			message: hasConfig ? "Hub 缺少 manifest.json，请重新推送一次" : "Hub 目录为空，请从当前库初始化",
			key: hasConfig ? "hub.health.configNoManifest" : "hub.health.emptyDir",
		};
	}

	// 抽查文件是否完整
	const configDir = hubConfigDir(hubPath);
	const sample = manifest.files.slice(0, 30);
	let missing = 0;
	for (const f of sample) {
		if (!(await fs.exists(relToAbs(configDir, f.path)))) missing++;
	}
	if (missing > 0) {
		return {
			ok: false,
			level: "warn",
			message: `抽查 ${sample.length} 个文件中有 ${missing} 个缺失，建议重新推送后再同步`,
			key: "hub.health.missingFiles",
			params: { sample: String(sample.length), missing: String(missing) },
			manifest,
		};
	}
	return {
		ok: true,
		level: "ok",
		message: `Hub 正常（${manifest.files.length} 个文件，版本 ${manifest.configVersion}）`,
		key: "hub.health.ok",
		params: { count: String(manifest.files.length), version: manifest.configVersion },
		manifest,
	};
}

/** 目标库相对 Hub 的状态（FR-204） */
export type VaultSyncStatus = "consistent" | "behind" | "uninitialized" | "unknown";

export async function vaultStatus(fs: FsApi, vaultPath: string, plan: SyncPlan | null): Promise<VaultSyncStatus> {
	if (!plan) return "unknown";
	const vp = plan.plans.find((p) => p.vaultPath === vaultPath);
	if (!vp) return "unknown";
	if (vp.error) return "uninitialized";
	if (vp.summary.create + vp.summary.update + vp.summary.delete > 0) return "behind";
	return "consistent";
}

/** 判断目录是否为合法 vault（含 .obsidian） */
export async function isValidVault(fs: FsApi, dir: string): Promise<boolean> {
	return (await fs.exists(dir)) && (await fs.exists(vaultConfigDir(dir)));
}
