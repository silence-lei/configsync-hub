/** 基于 Node `fs` 的 FsApi 实现（桌面端） */

import { promises as fsp } from "fs";
import * as path from "path";
import { setTimeout as sleep } from "timers/promises";
import { FsApi, StatInfo } from "../core/fs";

function tmpName(p: string): string {
	const rand = Math.random().toString(36).slice(2, 8);
	return `${p}.cstmp-${Date.now()}-${rand}`;
}

function isRetryableRenameError(e: unknown): boolean {
	const code = (e as NodeJS.ErrnoException | undefined)?.code;
	return code === "EPERM" || code === "EBUSY" || code === "EACCES";
}

/**
 * 把临时文件落到目标路径（T18）。
 * Windows 上杀软 / 同步盘可能短暂占用目标文件导致 EPERM/EBUSY：
 * 先做短间隔重试，仍失败则退化为 copyFile + unlink 临时文件。
 */
async function renameWithFallback(from: string, to: string): Promise<void> {
	const delays = [50, 150, 300];
	for (let attempt = 0; attempt <= delays.length; attempt++) {
		try {
			await fsp.rename(from, to);
			return;
		} catch (e) {
			if (!isRetryableRenameError(e)) throw e;
			if (attempt === delays.length) {
				await fsp.copyFile(from, to);
				try {
					await fsp.unlink(from);
				} catch {
					/* 临时文件清理失败可留给启动清理 */
				}
				return;
			}
			await sleep(delays[attempt]);
		}
	}
}

/**
 * 清理目录树里遗留的 `.cstmp-*` 临时文件（T18）。
 * 只删超过 maxAgeMs 的，避免误删正在写入的临时文件。
 */
export async function cleanupStaleTempFiles(dir: string, maxAgeMs = 24 * 60 * 60 * 1000): Promise<number> {
	let removed = 0;
	const walk = async (current: string): Promise<void> => {
		let names: string[];
		try {
			names = await fsp.readdir(current);
		} catch {
			return;
		}
		for (const name of names) {
			const abs = path.join(current, name);
			let st;
			try {
				st = await fsp.lstat(abs);
			} catch {
				continue;
			}
			if (st.isDirectory()) {
				if (name === "node_modules" || name === ".git") continue;
				await walk(abs);
				continue;
			}
			if (!st.isFile() || !name.includes(".cstmp-")) continue;
			if (Date.now() - st.mtimeMs < maxAgeMs) continue;
			try {
				await fsp.unlink(abs);
				removed++;
			} catch {
				/* 忽略占用 / 权限失败 */
			}
		}
	};
	await walk(dir);
	return removed;
}

export const nodeFs: FsApi = {
	async exists(p: string): Promise<boolean> {
		try {
			await fsp.access(p);
			return true;
		} catch {
			return false;
		}
	},

	async stat(p: string): Promise<StatInfo | null> {
		try {
			const s = await fsp.stat(p);
			return { size: s.size, mtimeMs: s.mtimeMs, isDirectory: s.isDirectory(), isFile: s.isFile() };
		} catch {
			return null;
		}
	},

	async readFile(p: string): Promise<Buffer> {
		return fsp.readFile(p);
	},

	/** 临时文件 + rename，保证原子性（NFR-02） */
	async writeFileAtomic(p: string, data: Buffer): Promise<void> {
		await fsp.mkdir(path.dirname(p), { recursive: true });
		const tmp = tmpName(p);
		await fsp.writeFile(tmp, data);
		try {
			await renameWithFallback(tmp, p);
		} catch (e) {
			try {
				await fsp.unlink(tmp);
			} catch {
				/* 忽略 */
			}
			throw e;
		}
	},

	async readdir(p: string): Promise<string[]> {
		try {
			return await fsp.readdir(p);
		} catch {
			return [];
		}
	},

	async mkdirp(p: string): Promise<void> {
		await fsp.mkdir(p, { recursive: true });
	},

	async remove(p: string): Promise<void> {
		await fsp.rm(p, { force: true, recursive: true });
	},

	async rename(from: string, to: string): Promise<void> {
		await fsp.rename(from, to);
	},
};
