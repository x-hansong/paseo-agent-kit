import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { PluginCleanup, PluginRpcContract, PluginSubscriptionContract } from "@getpaseo/plugin";
import type {
  PluginHandlerContext, PluginHookContext, PluginHookPayload, PluginHookResult,
  PluginServerContext, PluginSessionOpenRequest, PluginSettings, PluginSubscriptionContext,
} from "@getpaseo/plugin/server";
import type { ZodType } from "zod";
import {
  DEFAULT_KIT_HOST_SETTINGS, kitHostSettings, kitReportClientDiagRpc, kitSetModuleEnabledRpc,
  kitStateSubscription, kitStatusRpc, type KitHostSettings,
} from "../../shared/host/contracts.ts";
import type { KitModuleStatus, KitStateSnapshot, OpenBeforeErrorPolicy } from "../../shared/host/types.ts";
import type { KitServerModule } from "./types.ts";

const DEFAULT_OPEN_BEFORE_MODULE_TIMEOUT_MS = 8000;
type OpenHandler = (payload: PluginHookPayload<"agent.open.before">, context: PluginHookContext) =>
  Promise<PluginHookResult<"agent.open.before">>;
type Rpc = (input: unknown, context: PluginHandlerContext) => unknown;
type Stream = (input: unknown, context: PluginSubscriptionContext) =>
  void | PluginCleanup | Promise<void | PluginCleanup>;

async function serveStream(handler: Stream, input: unknown, ctx: PluginSubscriptionContext, lifetime: AbortSignal) {
  // The React Native ambient types omit Node's AbortSignal.any.
  const signal = (AbortSignal as typeof AbortSignal & {
    any(signals: AbortSignal[]): AbortSignal;
  }).any([ctx.signal, lifetime]);
  const result = handler(input, {
    ...ctx, signal, push: event => signal.aborted ? Promise.resolve() : ctx.push(event),
  });
  const cleanup = await result;
  // Async void closes a Paseo stream; sync void stays open until abort.
  if (result !== undefined && !cleanup) return;
  if (!signal.aborted) await new Promise<void>(resolve =>
    signal.addEventListener("abort", () => resolve(), { once: true }));
  await cleanup?.();
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

async function applyOpen(handler: OpenHandler, current: PluginSessionOpenRequest,
  context: PluginHookContext, timeout: number) {
  const request = { ...structuredClone({ ...current, tools: [] }), tools: [...current.tools] };
  const servers = { ...request.mcpServers };
  let timer: NodeJS.Timeout | undefined;
  try {
    const result = await Promise.race([
      handler({ request }, context),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`agent.open.before timed out after ${timeout}ms`)), timeout);
      }),
    ]);
    if (!result) return current;
    const tools = new Set<string>();
    for (const tool of result.tools) {
      if (tools.has(tool.name) || current.tools.some(t => t.name === tool.name && t !== tool)) {
        throw new Error(`Tool name collision: ${tool.name}`);
      }
      tools.add(tool.name);
    }
    for (const [key, server] of Object.entries(result.mcpServers)) {
      if (Object.hasOwn(servers, key) &&
          (servers[key] !== server || !isDeepStrictEqual(current.mcpServers[key], server))) {
        throw new Error(`MCP server collision: ${key}`);
      }
    }
    return { ...current, ...result, capabilities: result.capabilities ?? current.capabilities };
  } finally {
    clearTimeout(timer);
  }
}

export async function runServerHost(rootServer: PluginServerContext, modules: readonly KitServerModule[],
  { openBeforeModuleTimeoutMs = DEFAULT_OPEN_BEFORE_MODULE_TIMEOUT_MS } = {}) {
  const base = (rootServer as { dataDir?: string }).dataDir ?? path.join(
    process.env.PASEO_HOME?.trim() || path.join(os.homedir(), ".paseo"), "plugin-data", "paseo-agent-kit");
  const settings = rootServer.registerSettings(kitHostSettings);
  let policy = DEFAULT_KIT_HOST_SETTINGS.policiesErrorPolicy;
  const listeners = new Set<(state: KitStateSnapshot) => Promise<void>>();
  const open = new Set<{ status: KitModuleStatus; handler: OpenHandler; policy: OpenBeforeErrorPolicy }>();
  let removeMaster: (() => void) | undefined;
  const report = (id: string, error: unknown) => console.error(`[paseo-agent-kit][${id}]`, message(error));

  function snapshot(): KitStateSnapshot {
    return { policiesErrorPolicy: policy, modules: slots.map(({ status }) => ({ ...status })) };
  }
  function broadcast() {
    const state = snapshot();
    for (const push of listeners) void push(state).catch(error => report("kit.state-stream", error));
  }
  const master: OpenHandler = async ({ request }, context) => {
    let current = request;
    const ordered = [...open].sort(({ status: a }, { status: b }) =>
      (a.openBeforePriority ?? 500) - (b.openBeforePriority ?? 500) || a.id.localeCompare(b.id));
    for (const entry of ordered) {
      const { status, handler } = entry;
      if (!open.has(entry) || status.status !== "running") continue;
      try {
        const next = await applyOpen(handler, current, context, openBeforeModuleTimeoutMs);
        if (!open.has(entry)) continue;
        current = next;
        if (status.lastOpenBeforeError !== null) {
          status.lastOpenBeforeError = null;
          broadcast();
        }
      } catch (error) {
        if (!open.has(entry)) continue;
        status.lastOpenBeforeError = message(error);
        report(status.id, error);
        broadcast();
        if ((status.id === "agent-policies" ? policy : entry.policy) === "fail-closed") throw error;
      }
    }
    return current;
  };

  function createSlot({ meta, predeclaredContracts: contracts, contributeServer }: KitServerModule) {
    const { id, title, titleZhCN, description, descriptionZhCN, icon, origin } = meta;
    const status: KitModuleStatus = {
      id, title, titleZhCN, description, descriptionZhCN, icon, origin,
      enabled: false, status: "disabled", error: null, lastOpenBeforeError: null,
      dataDir: path.join(base, "modules", id), openBeforePriority: meta.openBeforePriority ?? null,
    };
    const docs = new Map<string, PluginSettings<ZodType>>();
    for (const def of contracts?.settings ?? []) docs.set(def.id, rootServer.registerSettings(def));
    const handlers = new Map<string, Rpc | Stream>();
    const declared = new Set<string>();
    const cleanups = new Set<PluginCleanup>();
    let lifetime = new AbortController();

    function active(name: string) {
      const handler = handlers.get(name);
      if (status.status !== "running" || !handler) {
        throw new Error(`[paseo-agent-kit] Module "${id}" is ${status.status}`);
      }
      return handler;
    }
    for (const rpc of contracts?.rpcs ?? []) {
      declared.add(rpc.name);
      rootServer.handle(rpc, (input, ctx) => (active(rpc.name) as Rpc)(input, ctx));
    }
    for (const sub of contracts?.subscriptions ?? []) {
      declared.add(sub.name);
      // Refuse synchronously, before Paseo acknowledges the subscription.
      rootServer.handle(sub, (input, ctx) => serveStream(active(sub.name) as Stream, input, ctx, lifetime.signal));
    }
    function track(remove: PluginCleanup) {
      const once = () => { if (cleanups.delete(once)) return remove(); };
      cleanups.add(once);
      return once;
    }
    const scoped = {
      ...rootServer, dataDir: status.dataDir,
      handle(contract: PluginRpcContract | PluginSubscriptionContract, handler: Rpc | Stream) {
        if (!declared.has(contract.name) || handlers.has(contract.name)) {
          throw new Error(`Undeclared or duplicate handler: ${contract.name}`);
        }
        handlers.set(contract.name, handler);
      },
      registerSettings<Schema extends ZodType>(def: { id: string }): PluginSettings<Schema> {
        const doc = docs.get(def.id) as PluginSettings<Schema> | undefined;
        if (!doc) throw new Error(`Undeclared settings: ${def.id}`);
        return { read: () => doc.read(), subscribe: listener => track(doc.subscribe(listener)) };
      },
      addHook(name, handler) {
        if (name === "agent.open.before") {
          removeMaster ??= rootServer.addHook("agent.open.before", master);
          const entry = { status, handler: handler as OpenHandler, policy: meta.openBeforeErrorPolicy ?? "fail-open" };
          open.add(entry);
          return track(() => {
            open.delete(entry);
            if (!open.size) { removeMaster?.(); removeMaster = undefined; }
          });
        }
        const guarded = async (payload: PluginHookPayload<typeof name>, context: PluginHookContext) => {
          try { return await handler(payload, context); }
          catch (error) {
            report(id, error);
            if ((name.endsWith(".before") && name !== "agent.turn.before") || name === "worktree.create.after") throw error;
          }
        };
        return track(rootServer.addHook(name, guarded as typeof handler));
      },
    } satisfies PluginServerContext & { dataDir: string };

    async function stop() {
      lifetime.abort();
      handlers.clear();
      for (const cleanup of [...cleanups].reverse()) {
        try { await cleanup(); } catch (error) { report(id, error); }
      }
    }
    let initialized = false;
    async function setEnabled(enabled = meta.defaultEnabled) {
      if (initialized && enabled === status.enabled) return;
      const firstBoot = !initialized;
      initialized = true;
      status.enabled = enabled;
      status.error = status.lastOpenBeforeError = null;
      if (!enabled && !firstBoot) {
        status.status = "disabled";
        return stop();
      }
      try {
        await mkdir(status.dataDir, { recursive: true });
        if (!enabled) return;
        lifetime = new AbortController();
        track(await contributeServer(scoped));
        status.status = "running";
      } catch (error) {
        status.status = "failed";
        status.error = message(error);
        report(id, error);
        await stop();
      }
    }
    return { status, setEnabled };
  }

  const slots = modules.map(createSlot);
  let pending = Promise.resolve();
  function enqueue<T>(change: () => Promise<T>) {
    const result = pending.then(change);
    pending = result.then(() => {}, error => report("kit-host", error));
    return result;
  }
  async function reconcile(values: KitHostSettings) {
    policy = values.policiesErrorPolicy;
    for (const slot of slots) await slot.setEnabled(values.enabledModules[slot.status.id]);
    broadcast();
  }
  const initial = await settings.read();
  const unsubscribe = settings.subscribe(state => {
    if (state.status === "ready") return enqueue(() => reconcile(state.values));
  });
  await enqueue(() => reconcile(initial.status === "ready" ? initial.values : DEFAULT_KIT_HOST_SETTINGS));
  rootServer.handle(kitStatusRpc, snapshot);
  rootServer.handle(kitReportClientDiagRpc, (input) => {
    const caps = input.capabilities
      ? Object.entries(input.capabilities).map(([k, v]) => `${k}=${v ? 1 : 0}`).join(",")
      : "";
    const mods = input.modules
      ? input.modules.map((m) => `${m.id}:${m.status}${m.error ? `(${m.error})` : ""}`).join(",")
      : "";
    console.log(
      `[paseo-agent-kit] client-diag phase=${input.phase} v=${input.version} os=${input.platform}` +
        (caps ? ` caps=${caps}` : "") +
        (mods ? ` mods=${mods}` : "") +
        (input.detail ? ` detail=${input.detail}` : ""),
    );
    return { ok: true };
  });
  rootServer.handle(kitStateSubscription, async (_, { push }) => {
    const send = (state: KitStateSnapshot) => push({ type: "snapshot", state });
    listeners.add(send);
    console.log(`[paseo-agent-kit] stream=kit.state-stream event=open listeners=${listeners.size}`);
    try { await send(snapshot()); } catch (error) { listeners.delete(send); throw error; }
    return () => {
      listeners.delete(send);
      console.log(`[paseo-agent-kit] stream=kit.state-stream event=close listeners=${listeners.size}`);
    };
  });
  rootServer.handle(kitSetModuleEnabledRpc, ({ moduleId, enabled }) => enqueue(async () => {
    const slot = slots.find(s => s.status.id === moduleId);
    if (!slot) throw new Error(`Unknown module: ${moduleId}`);
    await slot.setEnabled(enabled);
    broadcast();
    const { status, error } = slot.status;
    return { ok: status !== "failed", moduleId, enabled, status, error };
  }));
  return async () => {
    await unsubscribe();
    listeners.clear();
    await enqueue(async () => { for (const slot of slots) await slot.setEnabled(false); });
  };
}
