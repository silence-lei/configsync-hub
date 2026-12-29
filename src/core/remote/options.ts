/**
 * 远端配置 options 的字段 schema（T15）。
 *
 * RemoteConfig.options 仍是 Record<string, string>（历史数据与 UI 表单都是字符串），
 * 但每个 RemoteKind 允许哪些键、哪些必填在这里集中声明，界面上保存/测试前做一次校验，
 * 避免拼错键名只能等到运行时才发现。
 */

import { RemoteKind } from "../types";
import { csError } from "../errors";

export interface RemoteOptionSpec {
	key: string;
	required?: boolean;
}

/** OAuth 内部字段：由授权/刷新流程写入，不属于用户手填项 */
const OAUTH_INTERNAL_OPTIONS: RemoteOptionSpec[] = [
	{ key: "accessToken" },
	{ key: "refreshToken" },
	{ key: "expiresAt" },
	{ key: "authorizedAt" },
];

const GIT_FIELDS: RemoteOptionSpec[] = [
	{ key: "token", required: true },
	{ key: "owner", required: true },
	{ key: "repo", required: true },
	{ key: "branch" },
	{ key: "apiBase" },
	{ key: "path" },
];

export const REMOTE_OPTION_SCHEMA: Record<RemoteKind, RemoteOptionSpec[]> = {
	github: GIT_FIELDS,
	gitlab: GIT_FIELDS,
	gitea: GIT_FIELDS,
	googledrive: [
		{ key: "clientId", required: true },
		{ key: "clientSecret" },
		{ key: "redirectPort" },
		{ key: "folderId" },
		{ key: "path" },
		...OAUTH_INTERNAL_OPTIONS,
	],
	onedrive: [
		{ key: "clientId", required: true },
		{ key: "redirectPort" },
		{ key: "path" },
		...OAUTH_INTERNAL_OPTIONS,
	],
	webdav: [
		{ key: "url", required: true },
		// 允许匿名 / 只读 WebDAV：user 与 password 保持可选
		{ key: "user" },
		{ key: "password" },
		{ key: "path" },
	],
	local: [
		{ key: "dir", required: true },
		{ key: "path" },
	],
};

export interface RemoteOptionIssue {
	kind: "missing" | "unknown";
	field: string;
}

export function validateRemoteOptions(kind: RemoteKind, options: Record<string, string> | undefined): RemoteOptionIssue[] {
	const fields = REMOTE_OPTION_SCHEMA[kind];
	if (!fields) return [{ kind: "unknown", field: kind }];
	const opt = options ?? {};
	const known = new Set(fields.map((f) => f.key));
	const issues: RemoteOptionIssue[] = [];
	for (const field of fields) {
		if (field.required && !String(opt[field.key] ?? "").trim()) {
			issues.push({ kind: "missing", field: field.key });
		}
	}
	for (const key of Object.keys(opt)) {
		if (!known.has(key)) issues.push({ kind: "unknown", field: key });
	}
	return issues;
}

/** 敏感字段：写盘前用 safeStorage 加密、读取后解密（T17） */
export const SECRET_REMOTE_OPTION_KEYS = ["token", "password", "clientSecret", "accessToken", "refreshToken"];

/** 校验并在不通过时抛出可翻译错误（UI 调用前使用） */
export function assertRemoteOptions(kind: RemoteKind, options: Record<string, string> | undefined): void {
	const issue = validateRemoteOptions(kind, options)[0];
	if (!issue) return;
	if (issue.kind === "missing") {
		throw csError("err.remoteOptionMissing", `缺少必填配置：${issue.field}`, { field: issue.field });
	}
	throw csError("err.remoteOptionUnknown", `未知配置项：${issue.field}`, { field: issue.field });
}
