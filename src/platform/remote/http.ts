/**
 * 远端同步用的 HTTP 助手。
 *
 * Obsidian 桌面版在渲染进程里有全局 fetch，插件本体也能用 Node 的 http 模块；
 * 这里统一封装超时、重试退避、错误提示与二进制读取（T11）。
 */

import { ConfigSyncError, csError } from "../../core/errors";

export interface HttpOptions {
	method?: string;
	headers?: Record<string, string>;
	body?: string | Buffer;
	timeoutMs?: number;
	/** 最大重试次数，默认 2（共 3 次尝试） */
	retries?: number;
}

export interface HttpResponse {
	status: number;
	ok: boolean;
	headers: Record<string, string>;
	text: string;
	json(): unknown;
	buffer(): Buffer;
	header(name: string): string | null;
}

const DEFAULT_RETRIES = 2;
const MAX_RETRY_DELAY_MS = 10_000;

async function sleep(ms: number): Promise<void> {
	await new Promise<void>((resolve) => window.setTimeout(resolve, ms));
}

function isSafeMethod(method: string): boolean {
	return method === "GET" || method === "HEAD" || method === "OPTIONS";
}

/** 只对幂等/明确未被处理的响应重试：429 任何方法可重试，5xx 与网络错误只重试安全方法 */
function shouldRetry(method: string, status?: number): boolean {
	if (status === 429) return true;
	if (isSafeMethod(method)) return status === undefined || status >= 500;
	return false;
}

function retryDelayMs(attempt: number, retryAfter: string | null): number {
	if (retryAfter) {
		const seconds = Number(retryAfter);
		if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds * 1000, MAX_RETRY_DELAY_MS);
		const at = Date.parse(retryAfter);
		if (Number.isFinite(at)) return Math.max(0, Math.min(at - Date.now(), MAX_RETRY_DELAY_MS));
	}
	return attempt === 0 ? 500 : 1500;
}

async function globalFetch(): Promise<typeof fetch | null> {
	try {
		if (typeof window !== "undefined" && typeof window.fetch === "function") {
			// 用箭头函数包一层，避免把 window 的方法直接摘下来丢失 this
			return (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => window.fetch(input, init);
		}
	} catch {
		/* ignore */
	}
	return null;
}

async function fetchWithRetry(url: string, opts: HttpOptions): Promise<Response> {
	const method = (opts.method ?? "GET").toUpperCase();
	const maxRetries = Math.max(0, opts.retries ?? DEFAULT_RETRIES);
	let lastError: unknown = null;
	for (let attempt = 0; attempt <= maxRetries; attempt++) {
		const controller = typeof AbortController === "function" ? new AbortController() : null;
		let timer: number | null = null;
		if (controller && opts.timeoutMs) {
			timer = window.setTimeout(() => controller.abort(), opts.timeoutMs);
		}
		try {
			const fetchFn = await globalFetch();
			if (!fetchFn) throw csError("err.fetchUnsupported", "当前环境不支持 fetch，无法进行云端同步");
			const init: RequestInit = {
				method,
				headers: opts.headers ?? {},
				...(opts.body !== undefined ? { body: opts.body as BodyInit } : {}),
				...(controller ? { signal: controller.signal } : {}),
			};
			const res = await fetchFn(url, init);
			if (timer !== null) window.clearTimeout(timer);
			if (attempt < maxRetries && shouldRetry(method, res.status)) {
				await sleep(retryDelayMs(attempt, res.headers.get("retry-after")));
				continue;
			}
			return res;
		} catch (e) {
			if (timer !== null) window.clearTimeout(timer);
			lastError = e;
			if (attempt >= maxRetries || !shouldRetry(method, undefined)) throw e;
			await sleep(retryDelayMs(attempt, null));
		}
	}
	throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export async function http(url: string, opts: HttpOptions = {}): Promise<HttpResponse> {
	const res = await fetchWithRetry(url, opts);
	const text = await res.text();
	const headers: Record<string, string> = {};
	res.headers.forEach?.((value, key) => {
		headers[key.toLowerCase()] = value;
	});
	return {
		status: res.status,
		ok: res.status >= 200 && res.status < 300,
		headers,
		text,
		json: () => JSON.parse(text) as unknown,
		buffer: () => Buffer.from(text, "binary"),
		header: (name: string) => headers[name.toLowerCase()] ?? null,
	};
}

/** 二进制下载（arrayBuffer → Buffer） */
export async function httpBuffer(url: string, opts: HttpOptions = {}): Promise<{ buffer: Buffer; status: number; header(name: string): string | null }> {
	const res = await fetchWithRetry(url, opts);
	const arrayBuffer = await res.arrayBuffer();
	const headers: Record<string, string> = {};
	res.headers.forEach?.((value, key) => {
		headers[key.toLowerCase()] = value;
	});
	return {
		buffer: Buffer.from(arrayBuffer),
		status: res.status,
		header: (name: string) => headers[name.toLowerCase()] ?? null,
	};
}

/** 请求失败时抛出的可读错误（可翻译） */
export function httpError(res: HttpResponse, ctx: string): Error {
	const detail = (res.text || "").replace(/\s+/g, " ").slice(0, 200);
	return new ConfigSyncError(
		"err.httpRequestFailed",
		`${ctx}：HTTP ${res.status}${detail ? ` — ${detail}` : ""}`,
		{ status: String(res.status), detail }
	);
}

export function requireOk(res: HttpResponse, ctx: string): HttpResponse {
	if (!res.ok) throw httpError(res, ctx);
	return res;
}

/** 取 JSON 字段（宽松，避免不同 API 字段缺失时炸栈） */
export function pick(source: unknown, key: string): unknown {
	if (!source || typeof source !== "object") return undefined;
	return (source as Record<string, unknown>)[key];
}
