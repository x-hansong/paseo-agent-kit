import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";

export const EN_MESSAGES = {
  pluginTitle: "Next Draft",
  commandAcceptTitle: "Accept predicted draft",
  commandDismissTitle: "Dismiss predicted draft",
  pillLabel: "Next draft",
  footerBadgeSpace: "Space",
  footerBadgeTab: "Tab",
  footerBadgeTap: "Fill",
  footerDismissA11y: "Dismiss predicted draft",
  footerFillA11y: "Insert predicted draft into message box",
  footerAltPrefix: "Or:",
  settingsLoadError: "Failed to load settings: {{error}}",
  saveSettingsFailed: "Failed to save settings. Please try again.",
  settingsSectionGeneral: "Prediction",
  settingsEnabledLabel: "Enable Next Draft",
  settingsEnabledHint:
    "Predict your next message at zero extra token cost using the active conversation context.",
  settingsInjectLabel: "Inline prompt tag (prefix-cache friendly)",
  settingsInjectHint:
    "Appends a short hidden-tag instruction on session open so every provider emits a next-step suggestion inside the same turn.",
  settingsFallbackLabel: "Local 0-token fallback",
  settingsFallbackHint:
    "Extracts clear single-step offers from the last paragraph when a reply has no inline tag (for example on resumed legacy sessions).",
  settingsSectionInput: "Quick Completion",
  settingsDesktopTabLabel: "Accept with Tab on Desktop / Web",
  settingsDesktopTabHint:
    "Shows the prediction as placeholder text in an empty composer and inserts it when you press Tab.",
  settingsSpaceModeLabel: "Accept with Space in empty composer",
  settingsSpaceModeHint:
    "Typing a single space into an empty composer replaces it with the predicted draft. Great on iOS/Android where there is no Tab key.",
  settingsSpaceMobile: "Mobile & compact only (recommended)",
  settingsSpaceAlways: "All platforms",
  settingsSpaceOff: "Off",
  settingsShowDesktopFooterLabel: "Always show footer bar on Desktop",
  settingsShowDesktopFooterHint:
    "Keep the clickable suggestion bar visible under the reply even when inline placeholder text is active.",
  settingsSectionProviders: "Provider Scope",
  settingsDisabledProvidersLabel: "Disabled providers",
  settingsDisabledProvidersHint:
    "Comma-separated provider IDs to skip (leave blank to cover every provider, e.g. codex, claude, better-paseo-antigravity).",
  settingsDisabledProvidersPlaceholder: "e.g. grok, opencode",
  settingsSaveButton: "Save list",
  settingsSavedToast: "Settings saved",
} as const;

export type NextDraftMessageKey = keyof typeof EN_MESSAGES;

export const ZH_CN_MESSAGES: Record<NextDraftMessageKey, string> = {
  pluginTitle: "预测补全",
  commandAcceptTitle: "填入预测草稿",
  commandDismissTitle: "忽略预测草稿",
  pillLabel: "预测草稿",
  footerBadgeSpace: "空格补全",
  footerBadgeTab: "Tab",
  footerBadgeTap: "点按填入",
  footerDismissA11y: "忽略当前预测草稿",
  footerFillA11y: "将预测草稿填入输入框",
  footerAltPrefix: "备选：",
  settingsLoadError: "加载设置失败：{{error}}",
  saveSettingsFailed: "保存设置失败，请重试。",
  settingsSectionGeneral: "预测引擎",
  settingsEnabledLabel: "启用预测补全",
  settingsEnabledHint:
    "复用当前对话上下文与前缀缓存，零额外请求预测你的下一条消息。",
  settingsInjectLabel: "同轮隐藏标记注入（100% 复用前缀缓存）",
  settingsInjectHint:
    "在会话启动时注入极短指令，让所有支持的 Provider 在回复末尾顺带输出不可见预测标记，零额外 prefill 与延迟。",
  settingsFallbackLabel: "本地 0-token 规则兜底",
  settingsFallbackHint:
    "当回复未输出隐藏标记（如旧会话或个别模型未遵循）时，自动从最后一段提取明确的单步提议。",
  settingsSectionInput: "快捷补全交互",
  settingsDesktopTabLabel: "桌面 / Web 端按 Tab 补全",
  settingsDesktopTabHint:
    "在空输入框内显示灰色预测占位文本，按 Tab 键一键填入可编辑草稿。",
  settingsSpaceModeLabel: "空输入框按空格补全",
  settingsSpaceModeHint:
    "输入框为空时键入单个空格即自动替换为预测草稿，专为没有 Tab 键的 iOS / Android 手机端优化。",
  settingsSpaceMobile: "仅手机与窄屏端（推荐）",
  settingsSpaceAlways: "所有端均启用",
  settingsSpaceOff: "关闭",
  settingsShowDesktopFooterLabel: "桌面端始终显示底部提示条",
  settingsShowDesktopFooterHint:
    "即使输入框内已显示灰字占位，也在回复下方保留可点击的建议条与备选按钮。",
  settingsSectionProviders: "Provider 范围",
  settingsDisabledProvidersLabel: "排除的 Provider",
  settingsDisabledProvidersHint:
    "用逗号分隔要跳过的 Provider ID（留空则覆盖全部 Provider，例如 codex, claude, better-paseo-antigravity）。",
  settingsDisabledProvidersPlaceholder: "例如：grok, opencode",
  settingsSaveButton: "保存列表",
  settingsSavedToast: "设置已保存",
};

export const nextDraftMessages = defineTranslations({
  resources: {
    en: EN_MESSAGES,
    "zh-CN": ZH_CN_MESSAGES,
  },
});

export function useNextDraftI18n() {
  return useTranslation(nextDraftMessages);
}
