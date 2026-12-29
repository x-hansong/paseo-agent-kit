import type { PluginHookContext } from "@getpaseo/plugin/server";
import { z } from "zod";

const assistantEntry = z.object({
  turnId: z.string(),
  item: z.object({
    type: z.literal("assistant_message"),
    text: z.string().optional(),
    content: z.array(z.unknown()).optional(),
  }),
});
const textBlock = z.object({ type: z.literal("text"), text: z.string() });

export function extractTurnAssistantText(entries: readonly unknown[], turnId: string | null): string {
  if (turnId === null) return "";
  const chunks: string[] = [];
  for (const entry of entries) {
    const parsed = assistantEntry.safeParse(entry);
    if (!parsed.success || parsed.data.turnId !== turnId) continue;
    const { text, content } = parsed.data.item;
    if (text) chunks.push(text);
    else if (content) {
      for (const block of content) {
        const result = textBlock.safeParse(block);
        if (result.success) chunks.push(result.data.text);
      }
    }
  }
  return chunks.join("\n");
}

export async function readLatestTurnAssistantText(
  paseo: PluginHookContext["paseo"], agentId: string, turnId: string | null,
): Promise<string> {
  if (turnId === null) return "";
  try {
    const page = await paseo.agents.ref(agentId).timeline.refetch({
      direction: "tail", limit: 1, wholeTurns: true,
    });
    return extractTurnAssistantText(page.entries, turnId);
  } catch {
    return "";
  }
}
