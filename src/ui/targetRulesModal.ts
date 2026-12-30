/** 单目标库规则覆盖弹窗（T20） */

import { App, Modal, Setting } from "obsidian";
import { CATEGORIES, SyncCategoryId, TargetRuleOverrides, VaultTarget } from "../core/types";
import { parseList } from "../core/rules";
import { Translate } from "../i18n";

export class TargetRulesModal extends Modal {
	constructor(
		app: App,
		private readonly t: Translate,
		private readonly target: VaultTarget,
		private readonly onSave: (overrides: TargetRuleOverrides | undefined) => void | Promise<void>
	) {
		super(app);
	}

	onOpen(): void {
		const t = this.t;
		const { contentEl, titleEl } = this;
		titleEl.setText(t("targets.rulesTitle", { name: this.target.name }));
		contentEl.createEl("p", { text: t("targets.rulesDesc"), cls: "configsync-hub-muted" });

		const overrides = this.target.overrides ?? {};
		const categories: Partial<Record<SyncCategoryId, boolean>> = { ...(overrides.categories ?? {}) };
		let excludedPluginsText = (overrides.excludedPlugins ?? []).join("\n");
		let excludedPathsText = (overrides.excludedPaths ?? []).join("\n");

		for (const cat of CATEGORIES) {
			new Setting(contentEl)
				.setName(t(cat.labelKey))
				.setDesc(t(cat.descKey))
				.addDropdown((dd) => {
					dd.addOption("inherit", t("targets.ruleInherit"));
					dd.addOption("on", t("targets.ruleOn"));
					dd.addOption("off", t("targets.ruleOff"));
					const current =
						categories[cat.id] === true ? "on" : categories[cat.id] === false ? "off" : "inherit";
					dd.setValue(current).onChange((v) => {
						if (v === "inherit") delete categories[cat.id];
						else categories[cat.id] = v === "on";
					});
				});
		}

		new Setting(contentEl)
			.setName(t("targets.rulesExcludedPlugins"))
			.setDesc(t("targets.rulesExcludedPluginsDesc"))
			.setClass("configsync-hub-textarea")
			.addTextArea((ta) =>
				ta.setPlaceholder(t("content.excludedPluginsPlaceholder")).setValue(excludedPluginsText).onChange((v) => {
					excludedPluginsText = v;
				})
			);

		new Setting(contentEl)
			.setName(t("targets.rulesExcludedPaths"))
			.setDesc(t("targets.rulesExcludedPathsDesc"))
			.setClass("configsync-hub-textarea")
			.addTextArea((ta) =>
				ta.setPlaceholder(t("content.excludedPathsPlaceholder")).setValue(excludedPathsText).onChange((v) => {
					excludedPathsText = v;
				})
			);

		new Setting(contentEl)
			.addButton((b) =>
				b
					.setButtonText(t("targets.rulesReset"))
					.onClick(async () => {
						await this.onSave(undefined);
						this.close();
					})
			)
			.addButton((b) => b.setButtonText(t("common.cancel")).onClick(() => this.close()))
			.addButton((b) =>
				b
					.setButtonText(t("common.save"))
					.setCta()
					.onClick(async () => {
						const next: TargetRuleOverrides = {};
						if (Object.keys(categories).length) next.categories = categories;
						const excludedPlugins = parseList(excludedPluginsText);
						if (excludedPlugins.length) next.excludedPlugins = excludedPlugins;
						const excludedPaths = parseList(excludedPathsText);
						if (excludedPaths.length) next.excludedPaths = excludedPaths;
						const hasOverrides = Boolean(next.categories || next.excludedPlugins || next.excludedPaths);
						await this.onSave(hasOverrides ? next : undefined);
						this.close();
					})
			);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
