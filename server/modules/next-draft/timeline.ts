import { setTimeout as delay } from "node:timers/promises";
import type { PluginHookContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { isChildAgent } from "../../../shared/modules/next-draft/contracts.ts";
import { isProviderDisabled } from "./prompt.ts";

const messageEntry = z.object({
  seq: z.number().optional(),
  turnId: z.string().nullish(),
  item: z.object({
    id: z.string().optional(),
    type: z.enum(["user_message", "assistant_message"]),
    text: z.string().optional(),
    content: z.array(z.unknown()).optional(),
  }),
});
const textBlock = z.object({ type: z.literal("text"), text: z.string() });

function messages(entries: readonly unknown[]) {
  return entries.flatMap(entry => {
    const parsed = messageEntry.safeParse(entry);
    if (!parsed.success) return [];
    const { item, turnId, seq } = parsed.data;
    const text = item.text || item.content?.map(block => textBlock.safeParse(block).data?.text)
      .filter(Boolean).join("\n") || "";
    const resolvedTurnId = turnId || (seq !== undefined ? `seq:${seq}` : item.id ? `item:${item.id}` : undefined);
    return [{ turnId: resolvedTurnId, role: item.type === "user_message" ? "user" : "assistant", text: text.trim() }];
  });
}

type Messages = ReturnType<typeof messages>;

function latestTurnId(rows: Messages): string | null {
  return rows.findLast(message => message.role === "assistant")?.turnId ?? null;
}

export function extractLatestTurnId(entries: readonly unknown[]): string | null {
  return latestTurnId(messages(entries));
}

export function latestAssistantMessage(entries: readonly unknown[]): string {
  return messages(entries).findLast(message => message.role === "assistant" && message.text)?.text ?? "";
}

function assistantText(rows: Messages, turnId: string | null): string {
  if (!turnId) return "";
  return rows.filter(m => m.turnId === turnId && m.role === "assistant")
    .map(m => m.text).join("\n").trim();
}

export function extractTurnAssistantText(entries: readonly unknown[], turnId: string | null): string {
  return assistantText(messages(entries), turnId);
}

function contextFor(rows: Messages, maxChars = 6000): string {
  if (maxChars <= 0) return "";
  const turns: string[][] = [];
  for (const { role, text } of rows) {
    if (!text) continue;
    if (role === "user" || !turns.length) turns.push([]);
    const compact = text.replace(/(```|~~~)([\s\S]*?)\1/g, (block, _, code: string) =>
      code.length > 400 ? "[code truncated]" : block);
    turns[turns.length - 1].push(`${role}: ${compact}`);
  }
  return turns.slice(-3).flat().join("\n\n").slice(-maxChars);
}

export function buildAsyncContext(entries: readonly unknown[], maxChars = 6000): string {
  return contextFor(messages(entries), maxChars);
}

export async function readLatestTurnSnapshot(
  paseo: PluginHookContext["paseo"], agentId: string, expectedTurnId?: string,
  { retryDelayMs = 300, includeContext = false, disabledProviders = [], skipChildAgents = false }: {
    retryDelayMs?: number; includeContext?: boolean; disabledProviders?: readonly string[]; skipChildAgents?: boolean;
  } = {},
) {
  async function fetch() {
    let entries: readonly unknown[] = [];
    try {
      const page = await paseo.agents.ref(agentId).timeline.refetch({
        direction: "tail", limit: includeContext ? 40 : 1, wholeTurns: true,
      });
      const agent = page.agent;
      if (skipChildAgents && agent && isChildAgent(agent)) {
        return { turnId: null, assistantText: "", recentContext: "" };
      }
      if (!expectedTurnId && agent && (agent.background || agent.archivedAt ||
          (agent.status !== "idle" && agent.status !== "closed") || isProviderDisabled(agent.provider, disabledProviders))) {
        return { turnId: null, assistantText: "", recentContext: "" };
      }
      entries = page.entries;
    } catch {
      // A timeline can be unavailable just after the completion notification.
    }
    const rows = messages(entries);
    const turnId = expectedTurnId ?? latestTurnId(rows);
    return { turnId, assistantText: assistantText(rows, turnId), recentContext: contextFor(rows) };
  }
  const snapshot = await fetch();
  if (!expectedTurnId || !snapshot.turnId || snapshot.assistantText) return snapshot;
  await delay(retryDelayMs);
  return fetch();
}
