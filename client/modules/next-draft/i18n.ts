import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";

export const EN_MESSAGES = {
  pluginTitle: "Next Draft",
  commandAcceptTitle: "Accept predicted draft",
  commandDismissTitle: "Dismiss predicted draft",
  commandRunAsyncTitle: "Predict or compare with async Profile",
  commandToggleSlotTitle: "Switch active prediction slot",
  slashPredictDescription: "Predict or compare next draft using a Paseo Profile (default Sol)",
  pillLabel: "Next draft",
  footerBadgeSpace: "Space",
  footerBadgeTab: "Tab",
  footerBadgeTap: "Fill",
  footerSourceInline: "Inline",
  footerSourceFallback: "Local",
  footerSourceAsync: "{{profile}} · {{seconds}}s",
  footerSourceAsyncNoLatency: "{{profile}}",
  footerCompareWithProfile: "Compare ({{profile}})",
  footerGenerateWithProfile: "Predict with {{profile}}",
  footerRunningWithProfile: "Predicting with {{profile}}...",
  footerRerunA11y: "Re-run async prediction",
  footerRetryButton: "Retry",
  footerFailedPrefix: "Prediction failed: {{error}}",
  footerDismissA11y: "Dismiss predicted draft",
  footerFillA11y: "Insert predicted draft into message box",
  footerAltPrefix: "Or:",
  settingsLoadError: "Failed to load settings: {{error}}",
  saveSettingsFailed: "Failed to save settings. Please try again.",
  settingsSectionGeneral: "Stage 1: Zero-Overhead Prediction",
  settingsEnabledLabel: "Enable Next Draft",
  settingsEnabledHint:
    "Predict your next message after completed turns and persist suggestions on each conversation.",
  settingsInjectLabel: "Inline prompt tag (prefix-cache friendly)",
  settingsInjectHint:
    "Appends a short hidden-tag instruction on session open so supported providers emit a next-step suggestion inside the same turn.",
  settingsFallbackLabel: "Local 0-token fallback",
  settingsFallbackHint:
    "Extracts clear single-step offers or numbered choices from the final reply when no inline tag is present.",
  settingsSectionAsync: "Stage 2: Async Profile Fallback & Compare",
  settingsAsyncEnabledLabel: "Auto-run async Profile when Stage 1 misses",
  settingsAsyncEnabledHint:
    "When a reply has no inline tag and local rules do not match, asynchronously predict via a background Paseo Profile helper with tools disabled.",
  settingsAsyncProfileLabel: "Async prediction Profile",
  settingsAsyncProfileHint:
    "Select any host Paseo Profile (defaults to Sol). Matched by name across Fleet Sync hosts.",
  settingsAsyncProfileMissing: "{{name}} (not found on this host)",
  settingsAsyncThinkingLabel: "Async thinking depth",
  settingsAsyncThinkingHint:
    "Low minimizes latency for short draft predictions; Profile strictly follows the selected Profile setting.",
  settingsAsyncThinkingLow: "Low (faster, recommended)",
  settingsAsyncThinkingProfile: "Follow Profile default",
  settingsShowManualEmptyLabel: "Show predict button on legacy turns without drafts",
  settingsShowManualEmptyHint:
    "Shows a subtle button below existing conversations that have no prediction yet so you can trigger the async Profile in one tap.",
  settingsSectionInput: "Quick Completion",
  settingsDesktopTabLabel: "Accept with Tab on Desktop / Web",
  settingsDesktopTabHint:
    "Press Tab in an empty focused message box to insert the active prediction without mutating composer DOM.",
  settingsSpaceModeLabel: "Accept with Space in empty composer",
  settingsSpaceModeHint:
    "Typing a single space into an empty composer replaces it with the active prediction. Ideal on mobile.",
  settingsSpaceMobile: "Mobile & compact only (recommended)",
  settingsSpaceAlways: "All platforms",
  settingsSpaceOff: "Off",
  settingsShowDesktopFooterLabel: "Show native suggestion card on Desktop",
  settingsShowDesktopFooterHint:
    "Display the clickable native prediction card and side-by-side comparison below the reply on desktop.",
  settingsSectionProviders: "Provider Scope",
  settingsDisabledProvidersLabel: "Disabled providers (auto-trigger)",
  settingsDisabledProvidersHint:
    "Comma-separated provider IDs to skip for automatic inline injection and fallback (manual trigger still works).",
  settingsDisabledProvidersPlaceholder: "e.g. grok, opencode",
  settingsSaveButton: "Save list",
  settingsSavedToast: "Settings saved",
} as const;

export type NextDraftMessageKey = keyof typeof EN_MESSAGES;

export const ZH_CN_MESSAGES: Record<NextDraftMessageKey, string> = {
  pluginTitle: "预测补全",
  commandAcceptTitle: "填入预测草稿",
  commandDismissTitle: "忽略预测草稿",
  commandRunAsyncTitle: "用异步 Profile 生成或对比预测",
  commandToggleSlotTitle: "切换当前主采纳预测槽位",
  slashPredictDescription: "使用指定 Paseo Profile（默认 Sol）在当前会话生成或对比下一句预测",
  pillLabel: "预测草稿",
  footerBadgeSpace: "空格补全",
  footerBadgeTab: "Tab",
  footerBadgeTap: "点按填入",
  footerSourceInline: "内联",
  footerSourceFallback: "本地",
  footerSourceAsync: "{{profile}} · {{seconds}}s",
  footerSourceAsyncNoLatency: "{{profile}}",
  footerCompareWithProfile: "用 {{profile}} 对比",
  footerGenerateWithProfile: "用 {{profile}} 生成预测",
  footerRunningWithProfile: "正在用 {{profile}} 预测…",
  footerRerunA11y: "重新运行异步预测",
  footerRetryButton: "重试",
  footerFailedPrefix: "预测失败：{{error}}",
  footerDismissA11y: "忽略当前预测草稿",
  footerFillA11y: "将预测草稿填入输入框",
  footerAltPrefix: "备选：",
  settingsLoadError: "加载设置失败：{{error}}",
  saveSettingsFailed: "保存设置失败，请重试。",
  settingsSectionGeneral: "阶段一：零开销预测",
  settingsEnabledLabel: "启用预测补全",
  settingsEnabledHint:
    "在回合完成后预测你的下一条消息，并持久化绑定到会话元数据，闲置关闭或重启后仍可保留。",
  settingsInjectLabel: "同轮隐藏标记注入（100% 复用前缀缓存）",
  settingsInjectHint:
    "在会话启动时注入极短指令，让支持的 Provider 在回复末尾顺带输出不可见预测标记，零额外延迟。",
  settingsFallbackLabel: "本地 0-token 规则兜底",
  settingsFallbackHint:
    "当回复未输出隐藏标记时，自动从最后一段提取明确的单步提议或编号选项列表。",
  settingsSectionAsync: "阶段二：异步 Profile 兜底与对比",
  settingsAsyncEnabledLabel: "阶段一未命中时自动异步预测",
  settingsAsyncEnabledHint:
    "当回复无内联标记且本地规则未命中时，使用后台隔离的 Paseo Profile（禁用全部工具）异步补全预测。",
  settingsAsyncProfileLabel: "异步预测 Profile",
  settingsAsyncProfileHint:
    "选择本机任意已配置的 Paseo Profile（默认 Sol），跨机同步时优先按名称自动匹配。",
  settingsAsyncProfileMissing: "{{name}}（当前主机未找到该 Profile）",
  settingsAsyncThinkingLabel: "异步推理思考深度",
  settingsAsyncThinkingHint:
    "低思考深度可明显压低短文本预测耗时；跟随 Profile 则严格沿用该 Profile 的原始设置。",
  settingsAsyncThinkingLow: "低（更快，推荐）",
  settingsAsyncThinkingProfile: "跟随 Profile 默认值",
  settingsShowManualEmptyLabel: "存量无预测会话显示手动生成按钮",
  settingsShowManualEmptyHint:
    "在尚无预测结果的历史会话底部显示轻量触发按钮，方便随时一键测试异步 Profile 效果。",
  settingsSectionInput: "快捷补全交互",
  settingsDesktopTabLabel: "桌面 / Web 端按 Tab 补全",
  settingsDesktopTabHint:
    "在空输入框聚焦时按 Tab 键一键填入当前激活的预测草稿（不侵入修改输入框 DOM）。",
  settingsSpaceModeLabel: "空输入框按空格补全",
  settingsSpaceModeHint:
    "输入框为空时键入单个空格即自动替换为当前激活的预测草稿，适合无 Tab 键的手机端。",
  settingsSpaceMobile: "仅手机与窄屏端（推荐）",
  settingsSpaceAlways: "所有端均启用",
  settingsSpaceOff: "关闭",
  settingsShowDesktopFooterLabel: "桌面端显示原生预测卡片",
  settingsShowDesktopFooterHint:
    "在桌面端回复下方展示可点选的原生预测卡片与双槽对比视图。",
  settingsSectionProviders: "Provider 范围",
  settingsDisabledProvidersLabel: "自动触发排除的 Provider",
  settingsDisabledProvidersHint:
    "用逗号分隔跳过自动注入和自动兜底的 Provider ID（手动触发仍可用，留空则覆盖全部）。",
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
