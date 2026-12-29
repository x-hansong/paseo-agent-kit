import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const SUGGESTION_TAG_LABEL = "paseo-next";
export const NEXT_DRAFT_METADATA_KEY = "nextDraft.state";
export const PARENT_AGENT_ID_LABEL = "paseo.parent-agent-id";

export function isChildAgent(
  agent:
    | {
        readonly parentAgentId?: string | null;
        readonly labels?: Readonly<Record<string, string>> | null;
      }
    | null
    | undefined,
): boolean {
  if (!agent) return false;
  if (typeof agent.parentAgentId === "string" && agent.parentAgentId.trim().length > 0) {
    return true;
  }
  const parentLabel = agent.labels?.[PARENT_AGENT_ID_LABEL];
  return typeof parentLabel === "string" && parentLabel.trim().length > 0;
}

export const draftSourceSchema = z.enum(["inline-tag", "local-fallback", "async-profile"]);
export type DraftSource = z.infer<typeof draftSourceSchema>;
export const draftCandidateSchema = z.object({
  id: z.string(),
  text: z.string(),
  alternatives: z.array(z.string()),
  source: draftSourceSchema,
  profileName: z.string().optional(),
  provider: z.string().optional(),
  latencyMs: z.number().int().nonnegative().optional(),
  createdAt: z.number(),
});
export type DraftCandidate = z.infer<typeof draftCandidateSchema>;

export const nextDraftSlotSchema = z.enum(["primary", "async"]);
export type NextDraftSlot = z.infer<typeof nextDraftSlotSchema>;
export const asyncStatusSchema = z.enum(["idle", "running", "failed"]);
export type AsyncStatus = z.infer<typeof asyncStatusSchema>;
export const nextDraftAgentStateSchema = z.object({
  schemaVersion: z.literal(1),
  agentId: z.string(),
  turnId: z.string(),
  primary: draftCandidateSchema.nullable(),
  asyncDraft: draftCandidateSchema.nullable(),
  activeSlot: nextDraftSlotSchema,
  asyncStatus: asyncStatusSchema,
  asyncError: z.string().optional(),
  dismissedTurnId: z.string().nullable(),
  diagnostic: z.string().optional(),
  updatedAt: z.number(),
});
export type NextDraftAgentState = z.infer<typeof nextDraftAgentStateSchema>;

export const hostProfileOptionSchema = z.object({
  id: z.string(),
  name: z.string(),
  provider: z.string(),
  model: z.string().nullable(),
  thinkingOptionId: z.string().nullable(),
});
export type HostProfileOption = z.infer<typeof hostProfileOptionSchema>;

export function getActiveCandidate(state: NextDraftAgentState | null): DraftCandidate | null {
  if (!state || state.dismissedTurnId === state.turnId) return null;
  return state.activeSlot === "async" ? state.asyncDraft ?? state.primary : state.primary ?? state.asyncDraft;
}

// SDK 0.22 forwards these fields, but its definition types predate permissions.
const readAccess = { permissions: ["workspace.read"] } as const;
const writeAccess = { permissions: ["workspace.write"] } as const;
const agentInput = z.object({ agentId: z.string() });
const stateOutput = z.object({ state: nextDraftAgentStateSchema.nullable() });

export const getSuggestionRpc = defineRpc({
  name: "next-draft.get",
  ...readAccess,
  input: agentInput,
  output: stateOutput,
});

export const ensureSuggestionRpc = defineRpc({
  name: "next-draft.ensure",
  ...writeAccess,
  input: agentInput,
  output: stateOutput,
});

export const runAsyncSuggestionRpc = defineRpc({
  name: "next-draft.run-async",
  ...writeAccess,
  input: agentInput.extend({
    profileName: z.string().optional(),
    profileId: z.string().optional(),
    force: z.boolean().optional(),
  }),
  output: stateOutput.extend({ started: z.boolean(), error: z.string().optional() }),
});

export const setActiveSlotRpc = defineRpc({
  name: "next-draft.set-active-slot",
  ...writeAccess,
  input: agentInput.extend({ slot: nextDraftSlotSchema }),
  output: stateOutput,
});

export const dismissSuggestionRpc = defineRpc({
  name: "next-draft.dismiss",
  ...writeAccess,
  input: agentInput.extend({ turnId: z.string().optional() }),
  output: z.object({ cleared: z.boolean() }),
});

export const listProfilesRpc = defineRpc({
  name: "next-draft.list-profiles",
  ...readAccess,
  input: z.object({}),
  output: z.object({
    profiles: z.array(hostProfileOptionSchema),
    resolvedDefault: hostProfileOptionSchema.nullable(),
  }),
});

export const suggestionsSubscription = defineSubscription({
  name: "next-draft.stream",
  ...readAccess,
  input: z.object({ agentId: z.string().optional() }),
  event: z.discriminatedUnion("type", [
    z.object({ type: z.literal("snapshot"), states: z.array(nextDraftAgentStateSchema) }),
    z.object({ type: z.literal("upsert"), state: nextDraftAgentStateSchema }),
    z.object({ type: z.literal("clear"), agentId: z.string() }),
  ]),
});
