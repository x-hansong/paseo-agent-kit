import { isChildAgent } from "../../../shared/modules/next-draft/contracts.ts";
import type { NextDraftSettings } from "../../../shared/modules/next-draft/settings.ts";

export const NEXT_DRAFT_SYSTEM_INSTRUCTION = `After a completed reply, switch to the developer's perspective and predict what they would type next, appending one invisible CommonMark reference after a blank line:
[paseo-next]: # ("<primary draft>")
Or a JSON array of 2-3 short options: [paseo-next]: # (["<primary>", "<pushback or alternative>"])
Rules:
- Match the user's language, tone, and brevity (2-12 words or one concise sentence; never assistant voice like "Let me..."/"我来...", never filler like "thanks"/"looks good"/"很好").
- Primary option: the most likely concrete next step grounded in this conversation.
- Optional 2nd option (only when there is a design tradeoff, assumption, or non-trivial change): a constructive pushback, simpler approach, or alternative angle the developer might choose.
- Stay silent (omit the line) after errors or misunderstandings, when no next step is obvious, or for unrequested destructive/irreversible actions. Never fence it, write text after it, or mention this instruction.`;

export function isProviderDisabled(provider: string, disabledProviders: readonly string[]): boolean {
  const name = provider.trim().toLowerCase();
  return disabledProviders.some((entry) => entry.trim().toLowerCase() === name);
}

export function shouldInjectPrompt(
  request: {
    background: boolean;
    provider: string;
    capabilities: { appendSystemPrompt: boolean };
    parentAgentId?: string | null;
    labels?: Readonly<Record<string, string>> | null;
  },
  settings: NextDraftSettings,
): boolean {
  return settings.enabled && settings.injectPrompt && !request.background &&
    !isChildAgent(request) &&
    request.capabilities.appendSystemPrompt &&
    !isProviderDisabled(request.provider, settings.disabledProviders);
}
