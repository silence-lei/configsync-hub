/** 插件版本比较与差异汇总（T25） */

export interface PluginVersionDiff {
	pluginId: string;
	/** Hub 中的版本 */
	hubVersion: string;
	/** 目标库中的版本 */
	localVersion: string;
	/** upgrade = 同步后升级；downgrade = 同步后会降级 */
	direction: "upgrade" | "downgrade";
}

/** 宽松的语义化版本比较：取前 3 段数字，返回 >0 表示 a 比 b 新 */
export function comparePluginVersions(a: string, b: string): number {
	const parse = (value: string): number[] | null => {
		const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(value.trim());
		if (!match) return null;
		return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
	};
	const pa = parse(a);
	const pb = parse(b);
	if (pa && pb) {
		for (let i = 0; i < 3; i++) {
			if (pa[i] !== pb[i]) return pa[i] - pb[i];
		}
		return 0;
	}
	return a.localeCompare(b);
}

/** 对比 Hub 与目标库的插件版本，只返回有差异的项 */
export function diffPluginVersions(
	hubVersions: Record<string, string>,
	localVersions: Record<string, string>
): PluginVersionDiff[] {
	const out: PluginVersionDiff[] = [];
	for (const pluginId of Object.keys(hubVersions).sort()) {
		const hubVersion = hubVersions[pluginId];
		const localVersion = localVersions[pluginId];
		if (!hubVersion || !localVersion) continue;
		const cmp = comparePluginVersions(hubVersion, localVersion);
		if (cmp > 0) out.push({ pluginId, hubVersion, localVersion, direction: "upgrade" });
		else if (cmp < 0) out.push({ pluginId, hubVersion, localVersion, direction: "downgrade" });
	}
	return out;
}
