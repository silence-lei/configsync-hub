/**
 * ESLint flat config：对齐 Obsidian 社区插件市场的自动审核
 * （community.obsidian.md 提交后跑的就是 eslint-plugin-obsidianmd 这套规则）。
 *
 * 运行：npm run lint
 */

import obsidianmd from "eslint-plugin-obsidianmd";

export default [
	{
		ignores: ["node_modules/**", "main.js", ".tmp-test/**", "dist/**"],
	},
	// 新版 recommended 自带 typescript-eslint 配置、parser 与 projectService，
	// 展开即可与线上审核环境保持一致
	...obsidianmd.configs.recommended,
	{
		files: ["**/*.ts"],
		languageOptions: {
			parserOptions: {
				projectService: true,
				tsconfigRootDir: import.meta.dirname,
			},
		},
	},
];
