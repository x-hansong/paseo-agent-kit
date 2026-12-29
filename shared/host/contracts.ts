import { defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import {
  type KitModuleMeta,
  kitStateSnapshotSchema,
  moduleHealthStatusSchema,
  openBeforeErrorPolicySchema,
} from "./types.ts";

export const KIT_MODULES_META: readonly KitModuleMeta[] = [
  {
    id: "agent-policies",
    title: "Agent Policies",
    titleZhCN: "Agent 策略注入",
    description:
      "Composable behavioral policies, Profile-bound delegation rules, and mid-session policy attachments.",
    descriptionZhCN: "按 Provider、工作区与会话角色动态注入行为策略、Profile 委托规则与单轮附件。",
    icon: "ShieldCheck",
    origin: "first-party",
    defaultEnabled: true,
    openBeforePriority: 100,
    openBeforeErrorPolicy: "fail-open",
  },
  {
    id: "ref-fork",
    title: "Reference Fork",
    titleZhCN: "引用分叉",
    description:
      "Fork any conversation turn into a cross-model session backed by lazy read-only parent memory.",
    descriptionZhCN: "从任意历史轮次发起清爽的跨模型会话分叉，按需回溯父对话记忆。",
    icon: "GitFork",
    origin: "first-party",
    defaultEnabled: true,
    openBeforePriority: 200,
    openBeforeErrorPolicy: "fail-open",
  },
  {
    id: "next-draft",
    title: "Next Draft",
    titleZhCN: "预测补全",
    description:
      "Zero-overhead predictive next-message completion via inline hidden tags with Tab and Space accept.",
    descriptionZhCN: "基于隐藏内联标记的零额外开销下一句预测补全，支持桌面 Tab 与移动端空格补全。",
    icon: "Sparkles",
    origin: "first-party",
    defaultEnabled: true,
    openBeforePriority: 300,
    openBeforeErrorPolicy: "fail-open",
  },
  {
    id: "exporter",
    title: "Conversation Exporter",
    titleZhCN: "对话导出",
    description:
      "Export conversations as Markdown or JSON to your clipboard or a host folder (vendored sgoley/paseo-exporter).",
    descriptionZhCN: "将对话导出为 Markdown 或 JSON 至剪贴板或宿主机目录（集成自 paseo-exporter）。",
    icon: "FileDown",
    origin: "third-party",
    defaultEnabled: true,
  },
  {
    id: "prompt-manager",
    title: "Prompt Manager",
    titleZhCN: "提示词管理",
    description:
      "Markdown prompt library with template variables, version history, imports, and optional Git sync (vendored yannelli/paseo-prompt-manager).",
    descriptionZhCN: "Markdown 提示词库，支持模板变量、历史版本、导入与可选 Git 同步（集成自 paseo-prompt-manager）。",
    icon: "NotebookPen",
    origin: "third-party",
    defaultEnabled: true,
  },
] as const;

export const KIT_MODULES_BY_ID: ReadonlyMap<string, KitModuleMeta> = new Map(
  KIT_MODULES_META.map((meta) => [meta.id, meta]),
);

export const kitHostSettingsSchema = z.object({
  /** Per-module enable overrides keyed by module id. Missing keys fall back to module.defaultEnabled. */
  enabledModules: z.record(z.string(), z.boolean()).catch({}),
  /** Error policy when agent-policies throws inside agent.open.before (default fail-open). */
  policiesErrorPolicy: openBeforeErrorPolicySchema.catch("fail-open"),
});
export type KitHostSettings = z.output<typeof kitHostSettingsSchema>;

export const DEFAULT_KIT_HOST_SETTINGS: KitHostSettings = kitHostSettingsSchema.parse({});

export const kitHostSettings = defineSettings({
  id: "kit-host",
  scope: "host",
  version: 1,
  schema: kitHostSettingsSchema,
});

export const kitStatusRpc = defineRpc({
  name: "kit.status",
  input: z.object({}),
  output: kitStateSnapshotSchema,
});

export const kitSetModuleEnabledRpc = defineRpc({
  name: "kit.set-module-enabled",
  input: z.object({
    moduleId: z.string().min(1),
    enabled: z.boolean(),
  }),
  output: z.object({
    ok: z.boolean(),
    moduleId: z.string(),
    enabled: z.boolean(),
    status: moduleHealthStatusSchema,
    error: z.string().nullable(),
  }),
});

export const KIT_BUNDLE_VERSION = "0.3.0";

export const kitClientDiagInputSchema = z.object({
  version: z.string(),
  platform: z.string(),
  phase: z.enum(["boot", "reconcile", "footer"]),
  capabilities: z.record(z.string(), z.boolean()).optional(),
  modules: z
    .array(
      z.object({
        id: z.string(),
        status: z.enum(["mounted", "skipped", "failed", "unmounted"]),
        error: z.string().nullable(),
      }),
    )
    .optional(),
  detail: z.string().optional(),
});
export type KitClientDiagInput = z.output<typeof kitClientDiagInputSchema>;

export const kitReportClientDiagRpc = defineRpc({
  name: "kit.report-client-diag",
  input: kitClientDiagInputSchema,
  output: z.object({ ok: z.boolean() }),
});

export const kitStateSubscription = defineSubscription({
  name: "kit.state-stream",
  input: z.object({}),
  event: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("snapshot"),
      state: kitStateSnapshotSchema,
    }),
  ]),
});
