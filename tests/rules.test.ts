import { test } from "node:test";
import assert from "node:assert/strict";

import { applyRuleTemplate, buildRuleSet, classify, globToRegExp, isNeverSynced, parseList, pluginIdOf } from "../src/core/rules";
import { defaultSettings } from "../src/core/types";

test("workspace 与本插件数据永不参与同步", () => {
	assert.equal(isNeverSynced("workspace.json"), true);
	assert.equal(isNeverSynced("workspace-mobile.json"), true);
	assert.equal(isNeverSynced("plugins/configsync-hub/data.json"), true);
	assert.equal(isNeverSynced("configsync-hub/state.json"), true);
	assert.equal(isNeverSynced("configsync-hub-backups/x.zip"), true);
	assert.equal(isNeverSynced("plugins/dataview/main.js"), false);
});

test("路径分类", () => {
	assert.equal(classify("plugins/dataview/main.js"), "plugins");
	assert.equal(classify("plugins/dataview/data.json"), "pluginData");
	assert.equal(classify("themes/foo/theme.css"), "themes");
	assert.equal(classify("snippets/a.css"), "snippets");
	assert.equal(classify("appearance.json"), "appearance");
	assert.equal(classify("community-plugins.json"), "communityPlugins");
	assert.equal(classify("core-plugins.json"), "corePlugins");
	assert.equal(classify("hotkeys.json"), "hotkeys");
	assert.equal(classify("app.json"), "appSettings");
	assert.equal(classify("graph.json"), "graph");
	assert.equal(classify("daily-notes.json"), "corePluginData");
	assert.equal(classify("plugins/configsync-hub/data.json"), null);
	assert.equal(classify("random/unknown.txt"), null);
});

test("通配符规则", () => {
	assert.equal(globToRegExp("plugins/*/data.json").test("plugins/foo/data.json"), true);
	assert.equal(globToRegExp("plugins/*/data.json").test("plugins/foo/main.js"), false);
	assert.equal(globToRegExp("themes/**").test("themes/a/b.css"), true);
	assert.equal(globToRegExp("**/*.css").test("snippets/x.css"), true);
	assert.equal(globToRegExp("**/*.css").test("snippets/x.txt"), false);
});

test("规则集：分类开关与排除规则均生效", () => {
	const s = defaultSettings();
	assert.equal(buildRuleSet(s).isSynced("plugins/dataview/data.json"), true);

	s.categories.pluginData = false;
	assert.equal(buildRuleSet(s).isSynced("plugins/dataview/data.json"), false);
	assert.equal(buildRuleSet(s).isSynced("plugins/dataview/main.js"), true);

	s.categories.pluginData = true;
	s.excludedPlugins = ["dataview"];
	assert.equal(buildRuleSet(s).isSynced("plugins/dataview/main.js"), false);
	assert.equal(buildRuleSet(s).isSynced("plugins/templater/main.js"), true);

	s.excludedPlugins = [];
	s.excludedPaths = ["plugins/*/data.json"];
	assert.equal(buildRuleSet(s).isSynced("plugins/templater/data.json"), false);

	assert.equal(buildRuleSet(s).excludedBy("workspace.json"), "never");
});

test("插件 id 提取与列表解析", () => {
	assert.equal(pluginIdOf("plugins/dataview/main.js"), "dataview");
	assert.equal(pluginIdOf("themes/x.css"), null);
	assert.deepEqual(parseList("a, b\nc;;\n"), ["a", "b", "c"]);
});

test("T20：目标库规则覆盖只影响该库", () => {
	const s = defaultSettings();
	// 全局关闭外观，但该库强制开启；全局开启的类别在该库可单独关闭
	s.categories.appearance = false;
	const global = buildRuleSet(s);
	const over = buildRuleSet(s, {
		categories: { appearance: true, snippets: false },
		excludedPlugins: ["templater"],
		excludedPaths: ["themes/**"],
	});
	assert.equal(global.isSynced("appearance.json"), false);
	assert.equal(over.isSynced("appearance.json"), true);
	assert.equal(global.isSynced("snippets/a.css"), true);
	assert.equal(over.isSynced("snippets/a.css"), false);
	assert.equal(over.isSynced("plugins/templater/main.js"), false);
	assert.equal(over.isSynced("plugins/dataview/main.js"), true);
	assert.equal(over.isSynced("themes/blue/theme.css"), false);
	// 全局规则不被 overrides 污染
	assert.equal(global.isSynced("themes/blue/theme.css"), true);
});

test("T20：快捷模板只改类别开关", () => {
	const base = defaultSettings().categories;
	const noData = applyRuleTemplate(base, "excludeData");
	assert.equal(noData.pluginData, false);
	assert.equal(noData.plugins, true);
	assert.equal(noData.hotkeys, true);

	const pluginsThemes = applyRuleTemplate(base, "pluginsThemes");
	assert.equal(pluginsThemes.plugins, true);
	assert.equal(pluginsThemes.pluginData, true);
	assert.equal(pluginsThemes.themes, true);
	assert.equal(pluginsThemes.communityPlugins, true);
	assert.equal(pluginsThemes.appearance, false);
	assert.equal(pluginsThemes.snippets, false);
	assert.equal(pluginsThemes.hotkeys, false);

	const appearance = applyRuleTemplate(base, "appearanceSnippets");
	assert.equal(appearance.appearance, true);
	assert.equal(appearance.snippets, true);
	assert.equal(appearance.plugins, false);
	assert.equal(appearance.themes, false);
});
