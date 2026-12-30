/** 同步日志文件输出（FR-704）：带上下文（会话 / vault）与轮转上限（T16） */

import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "fs";
import * as path from "path";
import { Logger, LogLevel } from "../core/logger";
import { clearTimer, setTimer } from "./timers";

/** 单个日志文件上限 1MB；超出时保留后半段，避免无限增长 */
const MAX_LOG_BYTES = 1024 * 1024;
const KEEP_LOG_BYTES = 512 * 1024;

export class FileLogger implements Logger {
	private buffer: string[] = [];
	private timer: number | null = null;

	constructor(
		private readonly opts: {
			getPath: () => string | null;
			isEnabled: () => boolean;
			/** 结构化上下文，例如 { session: "s-xxx", vault: "notes" } */
			getContext?: () => Record<string, string | undefined>;
		}
	) {}

	private push(level: LogLevel, message: string): void {
		if (!this.opts.isEnabled()) return;
		const ctx = this.opts.getContext?.() ?? {};
		const meta = Object.keys(ctx)
			.filter((k) => ctx[k])
			.map((k) => `${k}=${ctx[k]}`)
			.join(" ");
		const line = `[${new Date().toISOString()}] ${level.toUpperCase()}${meta ? ` [${meta}]` : ""} ${message}`;
		this.buffer.push(line);
		if (this.timer !== null) return;
		this.timer = setTimer(() => {
			this.timer = null;
			this.flush();
		}, 400);
	}

	flush(): void {
		if (this.timer !== null) {
			clearTimer(this.timer);
			this.timer = null;
		}
		const lines = this.buffer.splice(0);
		if (!lines.length) return;
		const p = this.opts.getPath();
		if (!p) return;
		try {
			mkdirSync(path.dirname(p), { recursive: true });
			const text = lines.join("\n") + "\n";
			this.appendRotated(p, text);
		} catch {
			/* 日志失败不应影响主流程 */
		}
	}

	private appendRotated(p: string, text: string): void {
		let size = 0;
		try {
			size = statSync(p).size;
		} catch {
			size = 0;
		}
		if (size + Buffer.byteLength(text, "utf8") > MAX_LOG_BYTES) {
			const old = readFileSync(p);
			const start = Math.max(0, old.length - KEEP_LOG_BYTES);
			const tail = old.subarray(start);
			// 丢掉被截断的半行，保证日志从完整行开始
			const newline = tail.indexOf(10);
			const kept = newline >= 0 && newline < tail.length - 1 ? tail.subarray(newline + 1) : Buffer.alloc(0);
			writeFileSync(p, Buffer.concat([Buffer.from("[log rotated]\n", "utf8"), kept, Buffer.from(text, "utf8")]));
			return;
		}
		appendFileSync(p, text, "utf8");
	}

	debug(message: string): void {
		this.push("debug", message);
	}
	info(message: string): void {
		this.push("info", message);
	}
	warn(message: string): void {
		this.push("warn", message);
	}
	error(message: string): void {
		this.push("error", message);
	}
}
