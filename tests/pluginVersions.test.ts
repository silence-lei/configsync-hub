import { test } from "node:test";
import assert from "node:assert/strict";

import { comparePluginVersions, diffPluginVersions } from "../src/core/pluginVersions";

test("T25：插件版本比较与差异汇总", () => {
	assert.ok(comparePluginVersions("1.2.3", "1.2.2") > 0);
	assert.ok(comparePluginVersions("2.0", "1.9.9") > 0);
	assert.ok(comparePluginVersions("1.2.3", "1.2.10") < 0, "两位序号按数值比较");
	assert.equal(comparePluginVersions("1.2.3", "1.2.3"), 0);
	assert.equal(comparePluginVersions("v1.2.3", "1.2.3"), 0);
	assert.ok(comparePluginVersions("abc", "abd") < 0, "无法解析时退回字符串比较");

	const diffs = diffPluginVersions(
		{ a: "2.0.0", b: "1.0.0", c: "1.0.0", onlyHub: "1.0.0" },
		{ a: "1.0.0", b: "3.0.0", c: "1.0.0", onlyLocal: "1.0.0" }
	);
	assert.deepEqual(
		diffs.map((d) => [d.pluginId, d.direction, d.hubVersion, d.localVersion]),
		[
			["a", "upgrade", "2.0.0", "1.0.0"],
			["b", "downgrade", "1.0.0", "3.0.0"],
		]
	);
});
