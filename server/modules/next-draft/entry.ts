import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { PluginHookContext, PluginServerContext } from "@getpaseo/plugin/server";
import {
  dismissSuggestionRpc, ensureSuggestionRpc, getSuggestionRpc, hostProfileOptionSchema, isChildAgent, listProfilesRpc,
  runAsyncSuggestionRpc, setActiveSlotRpc, suggestionsSubscription, type NextDraftAgentState,
} from "../../../shared/modules/next-draft/contracts.ts";
import { DEFAULT_NEXT_DRAFT_SETTINGS, nextDraftSettings, type NextDraftSettings } from "../../../shared/modules/next-draft/settings.ts";
import { AsyncPredictionWorker } from "./async-worker.ts";
import { extractLocalFallback } from "./fallback.ts";
import { parseInlineNextTag } from "./parser.ts";
import { formatProfileProvider, readProfiles, resolveProfile } from "./profiles.ts";
import { isProviderDisabled, NEXT_DRAFT_SYSTEM_INSTRUCTION, shouldInjectPrompt } from "./prompt.ts";
import { StateStore } from "./state-store.ts";
import { readLatestTurnSnapshot } from "./timeline.ts";

type Paseo = PluginHookContext["paseo"];
type RunInput = RpcInput<typeof runAsyncSuggestionRpc>;
type RunResult = RpcOutput<typeof runAsyncSuggestionRpc>;

function stageOne(agentId: string, turnId: string, reply: string, settings: NextDraftSettings): NextDraftAgentState {
  const inline = parseInlineNextTag(reply);
  const draft = inline ?? (settings.localFallback ? extractLocalFallback(reply) : null);
  const diagnostic = inline ? "inline-ok" : draft ? "fallback-ok" : reply ? "no-tag" : "empty-timeline";
  console.log(`[next-draft] agent=${agentId.slice(0, 8)} turn=${turnId.slice(0, 8)} stage1=${diagnostic}`);
  const now = Date.now();
  return {
    schemaVersion: 1, agentId, turnId, diagnostic, updatedAt: now,
    primary: draft && {
      id: randomUUID(), createdAt: now, source: inline ? "inline-tag" : "local-fallback",
      text: draft.text, alternatives: [...draft.alternatives],
    },
    asyncDraft: null, activeSlot: "primary", asyncStatus: "idle", dismissedTurnId: null,
  };
}

function profileChoice(settings: NextDraftSettings, input?: RunInput) {
  return {
    profileId: input?.profileId ?? (input?.profileName ? null : settings.asyncProfileId),
    profileName: input?.profileName ?? settings.asyncProfileName,
  };
}

export default function contribute(server: PluginServerContext & { dataDir?: string }) {
  const document = server.registerSettings(nextDraftSettings);
  const dataDir = server.dataDir ?? tmpdir();
  const store = new StateStore(dataDir);
  const worker = new AsyncPredictionWorker(dataDir);
  const pending = new Map<string, { users: number; turnId?: string }>();

  async function readSettings() {
    try {
      const state = await document.read();
      if (state.status === "ready") return state.values;
    } catch {
      // A settings read must not prevent an agent from opening.
    }
    return DEFAULT_NEXT_DRAFT_SETTINGS;
  }

  // Concurrent ensure and prediction requests share the same turn lifetime.
  async function duringTurn<T>(agentId: string, run: (current: () => boolean) => Promise<T>, turnId?: string) {
    const token = pending.get(agentId) ?? { users: 0, turnId };
    pending.set(agentId, token);
    token.users++;
    const current = () => pending.get(agentId) === token;
    try {
      return await run(current);
    } finally {
      if (--token.users === 0 && current()) pending.delete(agentId);
    }
  }

  function invalidate(agentId: string, paseo: Paseo) {
    pending.delete(agentId);
    worker.cancelAgent(agentId);
    return store.clear(agentId, paseo);
  }

  async function predict(
    paseo: Paseo, settings: NextDraftSettings, target: Pick<NextDraftAgentState, "agentId" | "turnId">,
    recentContext: string, current: () => boolean, input?: RunInput,
  ): Promise<RunResult> {
    const { agentId, turnId } = target;
    const choice = profileChoice(settings, input);
    const profile = resolveProfile(await readProfiles(paseo), choice);
    const state = store.get(agentId);
    const allowReplaceRunning = Boolean(input && (input.force || input.profileName || input.profileId));
    if (!current() || state?.turnId !== turnId || (state.asyncStatus === "running" && !allowReplaceRunning)) {
      return { state, started: false };
    }
    if (state.asyncStatus === "running" && allowReplaceRunning) {
      worker.cancelAgent(agentId);
    }
    if (!input && (state.primary || state.asyncDraft || state.dismissedTurnId === turnId)) {
      return { state, started: false };
    }
    const base = { ...state, dismissedTurnId: null, updatedAt: Date.now() };
    delete base.asyncError;
    if (!profile) {
      const error = `Next Draft profile not found: ${choice.profileName.trim() || "Sol"}`;
      await store.upsert({ ...base, asyncStatus: "failed", asyncError: error }, paseo);
      return { state: store.get(agentId), started: false, error };
    }
    if (!input?.force && state.asyncDraft?.profileName === profile.name &&
        state.asyncDraft.provider === formatProfileProvider(profile)) {
      await store.upsert({ ...base, activeSlot: "async", asyncStatus: "idle" }, paseo);
      return { state: store.get(agentId), started: false };
    }
    await store.upsert({ ...base, asyncStatus: "running" }, paseo);
    if (!current() || store.get(agentId)?.turnId !== turnId) return { state: store.get(agentId), started: false };
    try {
      const asyncDraft = await worker.run({
        paseo, agentId, turnId, profile, recentContext,
        thinkingOverride: settings.asyncThinkingOverride, timeoutMs: settings.asyncTimeoutMs,
      });
      const latest = store.get(agentId);
      if (current() && latest?.turnId === turnId) {
        await store.upsert({ ...latest, asyncDraft, activeSlot: "async", asyncStatus: "idle", updatedAt: Date.now() }, paseo);
      }
      return { state: store.get(agentId), started: true };
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause);
      const latest = store.get(agentId);
      if (current() && latest?.turnId === turnId) {
        await store.upsert({ ...latest, asyncStatus: "failed", asyncError: error, updatedAt: Date.now() }, paseo);
      }
      return { state: store.get(agentId), started: true, error };
    }
  }

  function recover(paseo: Paseo, input: RunInput, runAsync: boolean): Promise<RunResult> {
    const { agentId } = input;
    return duringTurn(agentId, async current => {
      const settings = await readSettings();
      if (!settings.enabled || !current()) return { state: store.get(agentId), started: false };
      const [snapshot] = await Promise.all([
        readLatestTurnSnapshot(paseo, agentId, undefined, {
          includeContext: runAsync,
          disabledProviders: runAsync ? [] : settings.disabledProviders,
          skipChildAgents: !runAsync,
        }),
        store.readPersistedOrMetadata(agentId, paseo),
      ]);
      const { turnId, assistantText, recentContext } = snapshot;
      const state = store.get(agentId);
      if (!current() || !turnId) return { state, started: false };
      if (state?.turnId !== turnId) {
        worker.cancelAgent(agentId);
        await store.upsert(stageOne(agentId, turnId, assistantText, settings), paseo);
      } else if (!state.primary && (runAsync || state.diagnostic === "empty-timeline") && assistantText) {
        const { primary, diagnostic, updatedAt } = stageOne(agentId, turnId, assistantText, settings);
        await store.upsert({ ...state, primary, diagnostic, updatedAt }, paseo);
      }
      if (!runAsync || !current()) return { state: store.get(agentId), started: false };
      return predict(paseo, settings, { agentId, turnId }, recentContext, current, input);
    });
  }

  server.handle(getSuggestionRpc, async ({ agentId }, { paseo }) => ({
    state: await store.readPersistedOrMetadata(agentId, paseo),
  }));
  server.handle(ensureSuggestionRpc, async (input, { paseo }) => ({
    state: (await recover(paseo, input, false)).state,
  }));
  server.handle(runAsyncSuggestionRpc, (input, { paseo }) => recover(paseo, input, true));
  server.handle(setActiveSlotRpc, async ({ agentId, slot }, { paseo }) => {
    await store.readPersistedOrMetadata(agentId, paseo);
    const state = store.get(agentId);
    if (state) await store.upsert({ ...state, activeSlot: slot, updatedAt: Date.now() }, paseo);
    return { state: store.get(agentId) };
  });
  server.handle(dismissSuggestionRpc, async ({ agentId, turnId }, { paseo }) => ({
    cleared: await store.dismiss(agentId, turnId, paseo),
  }));
  server.handle(listProfilesRpc, async (_, { paseo }) => {
    const [settings, available] = await Promise.all([readSettings(), readProfiles(paseo)]);
    const profiles = available.map(profile => hostProfileOptionSchema.parse(profile));
    return { profiles, resolvedDefault: resolveProfile(profiles, profileChoice(settings)) };
  });
  server.handle(suggestionsSubscription, async ({ agentId }, { push, signal, paseo }) => {
    if (agentId) await store.readPersistedOrMetadata(agentId, paseo);
    const matches = (id: string) => agentId === undefined || agentId === id;
    const states = store.list().filter(state => matches(state.agentId));
    const scopeLabel = agentId ? agentId.slice(0, 8) : "*";
    console.log(`[next-draft] stream=open scope=${scopeLabel} states=${states.length}`);
    const snapshot = push({ type: "snapshot", states });
    const unsubscribe = store.subscribe(event => {
      if (matches(event.type === "clear" ? event.agentId : event.state.agentId)) {
        void push(event).catch(cleanup);
      }
    });
    let closed = false;
    function cleanup() {
      if (closed) return;
      closed = true;
      signal.removeEventListener("abort", cleanup);
      unsubscribe();
      console.log(`[next-draft] stream=close scope=${scopeLabel}`);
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
      if (request.background || request.labels?.["paseo.nextDraft.helper"] === "true" || isChildAgent(request)) return;
      if (!shouldInjectPrompt(request, await readSettings())) return;
      return {
        ...request,
        appendSystemPrompt: [...(request.appendSystemPrompt ?? []), NEXT_DRAFT_SYSTEM_INSTRUCTION],
      };
    }),
    server.addHook("agent.turn.before", async ({ agent }, { paseo }) => invalidate(agent.id, paseo)),
    server.addHook("agent.archive.after", async ({ agent }, { paseo }) => invalidate(agent.id, paseo)),
    server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
      if (agent.background || isChildAgent(agent) || outcome.kind !== "completed" || !turnId) return;
      const agentId = agent.id;
      if (pending.get(agentId)?.turnId === turnId) return;
      if (store.get(agentId)?.turnId !== turnId) {
        pending.delete(agentId);
        worker.cancelAgent(agentId);
      }
      await duringTurn(agentId, async current => {
        const settings = await readSettings();
        if (!current() || !settings.enabled || isProviderDisabled(agent.provider, settings.disabledProviders)) return;
        const snapshot = await readLatestTurnSnapshot(paseo, agentId, turnId, { skipChildAgents: true });
        if (!current() || !snapshot.turnId) return;
        const { assistantText } = snapshot;
        const state = stageOne(agentId, turnId, assistantText, settings);
        const existing = store.get(agentId);
        if (existing?.turnId !== turnId) await store.upsert(state, paseo);
        else if (!existing.primary && state.primary) {
          await store.upsert({ ...existing, primary: state.primary, diagnostic: state.diagnostic, updatedAt: state.updatedAt }, paseo);
        }
        const latest = store.get(agentId);
        if (!current() || !settings.asyncFallbackEnabled || latest?.turnId !== turnId ||
            latest.primary || latest.asyncDraft || latest.asyncStatus === "running") return;
        // Turn notifications run in the background. Keep their context alive through helper cleanup.
        const context = await readLatestTurnSnapshot(paseo, agentId, undefined, { includeContext: true });
        if (!current() || (context.turnId && context.turnId !== turnId)) return;
        await predict(paseo, settings, latest, context.recentContext || assistantText, current);
      }, turnId);
    }),
  ];

  return async () => {
    for (const remove of removers) remove();
    pending.clear();
    await worker.dispose();
    await store.dispose();
  };
}
