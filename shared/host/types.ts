import { z } from "zod";

export const openBeforeErrorPolicySchema = z.enum(["fail-open", "fail-closed"]);
export type OpenBeforeErrorPolicy = z.output<typeof openBeforeErrorPolicySchema>;

export const clientCapabilitySchema = z.enum([
  "addChatFooterItem",
  "addComposerPillItem",
  "addAction",
  "addKeybinding",
  "addCodeBlockRenderer",
  "addTimelineTransformer",
  "addWorkspaceRowBadgeItem",
  "addSidebarView",
]);
export type ClientCapability = z.output<typeof clientCapabilitySchema>;

export const moduleOriginSchema = z.enum(["first-party", "third-party"]);
export type ModuleOrigin = z.output<typeof moduleOriginSchema>;

export const moduleHealthStatusSchema = z.enum(["running", "disabled", "failed"]);
export type ModuleHealthStatus = z.output<typeof moduleHealthStatusSchema>;

export interface KitModuleMeta {
  readonly id: string;
  readonly title: string;
  readonly titleZhCN: string;
  readonly description: string;
  readonly descriptionZhCN: string;
  readonly icon: string;
  readonly origin: ModuleOrigin;
  readonly defaultEnabled: boolean;
  /** Lower runs earlier in agent.open.before. Omit if module registers no open hook. */
  readonly openBeforePriority?: number;
  readonly openBeforeErrorPolicy?: OpenBeforeErrorPolicy;
  /** Optional Paseo client methods required before mounting this module on client. */
  readonly requiredClientCapabilities?: readonly ClientCapability[];
}

export const kitModuleStatusSchema = z.object({
  id: z.string(),
  title: z.string(),
  titleZhCN: z.string(),
  description: z.string(),
  descriptionZhCN: z.string(),
  icon: z.string(),
  origin: moduleOriginSchema,
  enabled: z.boolean(),
  status: moduleHealthStatusSchema,
  error: z.string().nullable(),
  lastOpenBeforeError: z.string().nullable(),
  dataDir: z.string(),
  openBeforePriority: z.number().int().nullable(),
});
export type KitModuleStatus = z.output<typeof kitModuleStatusSchema>;

export const kitStateSnapshotSchema = z.object({
  modules: z.array(kitModuleStatusSchema),
  policiesErrorPolicy: openBeforeErrorPolicySchema,
});
export type KitStateSnapshot = z.output<typeof kitStateSnapshotSchema>;
