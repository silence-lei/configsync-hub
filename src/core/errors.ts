/**
 * 可翻译错误：核心/平台层抛出时携带 i18n 键与参数，
 * message 仍保留中文原文用于日志与测试断言，UI 层通过 t(code, params) 展示对应语言（T14）。
 */

export type ErrorParams = Record<string, string | number>;

export class ConfigSyncError extends Error {
	constructor(
		public readonly code: string,
		message: string,
		public readonly params?: Record<string, string>
	) {
		super(message);
		this.name = "ConfigSyncError";
	}
}

export function csError(code: string, message: string, params?: ErrorParams): ConfigSyncError {
	let normalized: Record<string, string> | undefined;
	if (params) {
		normalized = {};
		for (const key of Object.keys(params)) normalized[key] = String(params[key]);
	}
	return new ConfigSyncError(code, message, normalized);
}
