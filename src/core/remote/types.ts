/**
 * 远端同步抽象层。
 *
 * 设计要点：所有云平台只负责搬运「一个 Hub 快照 zip + 一份 meta」，
 * 与 Hub 内部结构解耦；这里定义的数据模型不含任何网络实现，便于单元测试。
 */

import { RemoteConfig, RemoteKind, RemoteSnapshotMeta } from "../types";

/** 传输层需要实现的最小接口（实现放在 src/platform/remote/） */
export interface RemoteTransport {
	readonly kind: RemoteKind;
	/** 读取远端 meta，不存在返回 null */
	readMeta(cfg: RemoteConfig): Promise<RemoteSnapshotMeta | null>;
	/** 下载远端快照内容 */
	download(cfg: RemoteConfig): Promise<{ meta: RemoteSnapshotMeta; data: Buffer }>;
	/** 上传快照与 meta */
	upload(cfg: RemoteConfig, snapshot: Buffer, meta: RemoteSnapshotMeta): Promise<void>;
	/** 连通性自检，失败请 throw Error(可直接展示的消息) */
	test(cfg: RemoteConfig): Promise<void>;
}

/** 远端与本地 Hub 的比较结果 */
export type RemoteComparison =
	/** 远端比本地新 */
	| "remote-newer"
	/** 本地比远端新 */
	| "local-newer"
	/** 版本一致 */
	| "same"
	/** 远端还没有快照 */
	| "empty";

export function compareVersions(local: string | undefined, remote: string | undefined): RemoteComparison {
	if (!remote) return "empty";
	if (!local) return "remote-newer";
	if (local === remote) return "same";
	const parsedLocal = parseConfigVersion(local);
	const parsedRemote = parseConfigVersion(remote);
	if (parsedLocal && parsedRemote) {
		// 先比日期（定长 YYYY.MM.DD，可直接字典序），同一天再按序号数值比较，
		// 否则 `-10` 会被字符串比较判成比 `-9` 小（T01）。
		const cmp = compareParsed(parsedRemote, parsedLocal);
		if (cmp === 0) return "same";
		return cmp > 0 ? "remote-newer" : "local-newer";
	}
	// 兼容无法识别的旧格式，退回字典序
	return remote > local ? "remote-newer" : "local-newer";
}

interface ParsedConfigVersion {
	date: string;
	seq: number;
}

function parseConfigVersion(version: string): ParsedConfigVersion | null {
	const match = /^(\d{4}\.\d{2}\.\d{2})(?:-(\d+))?$/.exec(version.trim());
	if (!match) return null;
	const seq = match[2] ? Number.parseInt(match[2], 10) : 0;
	if (!Number.isFinite(seq)) return null;
	return { date: match[1], seq };
}

/** 返回 > 0 表示 a 比 b 新 */
function compareParsed(a: ParsedConfigVersion, b: ParsedConfigVersion): number {
	if (a.date !== b.date) return a.date > b.date ? 1 : -1;
	return a.seq - b.seq;
}
