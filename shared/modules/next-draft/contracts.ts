import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const SUGGESTION_TAG_LABEL = "paseo-next";

export const suggestionSourceSchema = z.enum(["inline-tag", "local-fallback"]);
export type SuggestionSource = z.infer<typeof suggestionSourceSchema>;

export const suggestionRecordSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  turnId: z.string().nullable(),
  text: z.string(),
  alternatives: z.array(z.string()),
  source: suggestionSourceSchema,
  createdAt: z.number(),
});

export type SuggestionRecord = z.infer<typeof suggestionRecordSchema>;

export const getSuggestionRpc = defineRpc({
  name: "next-draft.get",
  input: z.object({
    agentId: z.string(),
  }),
  output: z.object({
    suggestion: suggestionRecordSchema.nullable(),
  }),
});

export const dismissSuggestionRpc = defineRpc({
  name: "next-draft.dismiss",
  input: z.object({
    agentId: z.string(),
    suggestionId: z.string().optional(),
  }),
  output: z.object({
    cleared: z.boolean(),
  }),
});

export const suggestionsSubscription = defineSubscription({
  name: "next-draft.stream",
  input: z.object({
    agentId: z.string().optional(),
  }),
  event: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("snapshot"),
      suggestions: z.array(suggestionRecordSchema),
    }),
    z.object({
      type: z.literal("upsert"),
      suggestion: suggestionRecordSchema,
    }),
    z.object({
      type: z.literal("clear"),
      agentId: z.string(),
    }),
  ]),
});
