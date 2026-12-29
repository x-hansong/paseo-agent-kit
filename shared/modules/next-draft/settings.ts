import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const spaceAcceptModeSchema = z.enum(["mobile", "always", "off"]);
export type SpaceAcceptMode = z.output<typeof spaceAcceptModeSchema>;

export const nextDraftSettingsSchema = z.object({
  enabled: z.boolean().catch(true),
  injectPrompt: z.boolean().catch(true),
  localFallback: z.boolean().catch(true),
  desktopTabAccept: z.boolean().catch(true),
  spaceAcceptMode: spaceAcceptModeSchema.catch("mobile"),
  showDesktopFooter: z.boolean().catch(true),
  asyncFallbackEnabled: z.boolean().catch(true),
  asyncProfileName: z.string().catch("Sol"),
  asyncProfileId: z.string().nullable().catch(null),
  asyncThinkingOverride: z.enum(["low", "profile"]).catch("low"),
  asyncTimeoutMs: z.number().int().min(5000).max(60000).catch(20000),
  showManualTriggerOnEmpty: z.boolean().catch(true),
  disabledProviders: z.array(z.string()).catch([]),
});

export type NextDraftSettings = z.output<typeof nextDraftSettingsSchema>;

export const DEFAULT_NEXT_DRAFT_SETTINGS: NextDraftSettings =
  nextDraftSettingsSchema.parse({});

export const nextDraftSettings = defineSettings({
  id: "next-draft",
  scope: "host",
  version: 1,
  schema: nextDraftSettingsSchema,
});
