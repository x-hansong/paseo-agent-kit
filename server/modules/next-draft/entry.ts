import { randomUUID } from "node:crypto";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { dismissSuggestionRpc, getSuggestionRpc, suggestionsSubscription } from "../../../shared/modules/next-draft/contracts.ts";
import { DEFAULT_NEXT_DRAFT_SETTINGS, nextDraftSettings } from "../../../shared/modules/next-draft/settings.ts";
import { extractLocalFallback } from "./fallback.ts";
import { parseInlineNextTag } from "./parser.ts";
import { isProviderDisabled, NEXT_DRAFT_SYSTEM_INSTRUCTION, shouldInjectPrompt } from "./prompt.ts";
import { SuggestionServerStore } from "./store.ts";
import { readLatestTurnAssistantText } from "./timeline.ts";

export default function contribute(server: PluginServerContext) {
  const document = server.registerSettings(nextDraftSettings);
  const store = new SuggestionServerStore();
  // A new turn or archive can arrive while the previous timeline read is pending.
  const pending = new Map<string, symbol>();

  async function readSettings() {
    try {
      const state = await document.read();
      if (state.status === "ready") return state.values;
    } catch {
      // A settings read must not prevent an agent from opening.
    }
    return DEFAULT_NEXT_DRAFT_SETTINGS;
  }

  function invalidate(agentId: string) {
    pending.delete(agentId);
    store.clear(agentId);
  }

  server.handle(getSuggestionRpc, ({ agentId }) => ({ suggestion: store.get(agentId) }));
  server.handle(dismissSuggestionRpc, ({ agentId, suggestionId }) => ({
    cleared: store.clear(agentId, suggestionId),
  }));
  server.handle(suggestionsSubscription, async ({ agentId }, { push, signal }) => {
    const matches = (id: string) => agentId === undefined || agentId === id;
    const suggestions = store.list().filter((record) => matches(record.agentId));
    const snapshot = push({ type: "snapshot", suggestions });
    const unsubscribe = store.subscribe((event) => {
      if (matches(event.type === "clear" ? event.agentId : event.suggestion.agentId)) {
        void push(event).catch(cleanup);
      }
    });
    function cleanup() {
      signal.removeEventListener("abort", cleanup);
      unsubscribe();
    }
    signal.addEventListener("abort", cleanup, { once: true });
    if (signal.aborted) cleanup();
    try {
      await snapshot;
      return cleanup;
    } catch (error) {
      cleanup();
      throw error;
    }
  });

  const removers = [
    server.addHook("agent.open.before", async ({ request }) => {
      if (!shouldInjectPrompt(request, await readSettings())) return;
      return {
        ...request,
        appendSystemPrompt: [...(request.appendSystemPrompt ?? []), NEXT_DRAFT_SYSTEM_INSTRUCTION],
      };
    }),
    server.addHook("agent.turn.before", async ({ agent }) => invalidate(agent.id)),
    server.addHook("agent.archive.after", async ({ agent }) => invalidate(agent.id)),
    server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
      if (agent.background || outcome.kind !== "completed" || !turnId) return;
      const token = Symbol();
      pending.set(agent.id, token);
      try {
        const settings = await readSettings();
        if (!settings.enabled || isProviderDisabled(agent.provider, settings.disabledProviders) ||
            pending.get(agent.id) !== token) return;
        const reply = await readLatestTurnAssistantText(paseo, agent.id, turnId);
        if (pending.get(agent.id) !== token) return;
        const inline = parseInlineNextTag(reply);
        const draft = inline ?? (settings.localFallback ? extractLocalFallback(reply) : null);
        if (!draft) {
          store.clear(agent.id);
          return;
        }
        store.set({
          id: randomUUID(), agentId: agent.id, turnId, createdAt: Date.now(),
          source: inline ? "inline-tag" : "local-fallback",
          text: draft.text, alternatives: [...draft.alternatives],
        });
      } finally {
        if (pending.get(agent.id) === token) pending.delete(agent.id);
      }
    }),
  ];

  return () => {
    for (const remove of removers) remove();
    pending.clear();
    for (const record of store.list()) store.clear(record.agentId);
  };
}
