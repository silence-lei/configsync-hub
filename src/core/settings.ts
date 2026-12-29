/**
 * 设置迁移与规范化（T15）。
 *
 * loadData() 读到的是任意历史 JSON：这里按 schemaVersion 逐级升级，
 * 并把类型不对/缺失的字段规范化，避免后续展开默认值时把坏数据带进运行时。
 */

import { ConfigSyncSettings, SETTINGS_SCHEMA_VERSION } from "./types";

export function migrateSettings(raw: unknown): Partial<ConfigSyncSettings> {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const data: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
	const fromVersion = typeof data["schemaVersion"] === "number" ? data["schemaVersion"] : 1;

	if (fromVersion < 2) {
		// v1 -> v2：pluginSelection 早期版本是字符串数组，统一转成 id -> true
		if (Array.isArray(data["pluginSelection"])) {
			const selection: Record<string, boolean> = {};
			for (const id of data["pluginSelection"] as unknown[]) {
				if (typeof id === "string" && id) selection[id] = true;
			}
			data["pluginSelection"] = selection;
		}
	}

	// 通用规范化（也兼容被手工改坏的 data.json）
	for (const key of ["targets", "excludedPlugins", "excludedPaths", "remotes", "pluginInventory"]) {
		if (!Array.isArray(data[key])) data[key] = [];
	}
	for (const key of ["categories", "backup", "remote"]) {
		const value = data[key];
		if (!value || typeof value !== "object" || Array.isArray(value)) delete data[key];
	}
	const selection = data["pluginSelection"];
	if (!selection || typeof selection !== "object" || Array.isArray(selection)) {
		data["pluginSelection"] = {};
	}
	data["schemaVersion"] = SETTINGS_SCHEMA_VERSION;
	return data;
}
