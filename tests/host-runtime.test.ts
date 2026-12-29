import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { z } from 'zod';
import type { AgentToolDefinition, PluginServerContext, PluginSessionOpenRequest } from '@getpaseo/plugin/server';
import { runServerHost } from '../server/host/runtime.ts';
import { SERVER_MODULES } from '../server/host/registry.ts';
import type { KitServerModule } from '../server/host/types.ts';
import { KIT_MODULES_META, kitHostSettingsSchema } from '../shared/host/contracts.ts';
import { kitStateSnapshotSchema } from '../shared/host/types.ts';
import { getSuggestionRpc, suggestionsSubscription } from '../shared/modules/next-draft/contracts.ts';
import { nextDraftSettings } from '../shared/modules/next-draft/settings.ts';

type Handler = (input: unknown, context: unknown) => unknown;
const moduleFor = (index: number, contributeServer: KitServerModule['contributeServer']): KitServerModule =>
  ({ meta: KIT_MODULES_META[index], contributeServer });

async function boot(t: TestContext, modules: KitServerModule[], enabledModules = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'kit-host-'));
  const handlers = new Map<string, Handler>();
  const hooks = new Map<string, Set<Handler>>();
  const docs = new Map<string, Set<Handler>>();
  const ready = (values: object) => ({ status: 'ready', revision: '1', values: kitHostSettingsSchema.parse(values) });
  const root = {
    dataDir,
    handle({ name }: { name: string }, handler: Handler) {
      assert(!handlers.has(name));
      handlers.set(name, handler);
    },
    addHook(name: string, handler: Handler) {
      const group = hooks.get(name) ?? new Set<Handler>();
      hooks.set(name, group);
      group.add(handler);
      return () => group.delete(handler);
    },
    registerSettings({ id }: { id: string }) {
      assert(!docs.has(id));
      const listeners = new Set<Handler>();
      docs.set(id, listeners);
      return {
        read: async () => ready({ enabledModules }),
        subscribe(listener: Handler) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      };
    },
  };
  const stop = await runServerHost(root as unknown as PluginServerContext, modules, { openBeforeModuleTimeoutMs: 20 });
  t.after(async () => {
    await stop();
    rmSync(dataDir, { recursive: true });
    for (const group of [...hooks.values(), ...docs.values()]) assert.equal(group.size, 0);
  });
  const call = async (name: string, input = {}, ctx = {}) => {
    const handler = handlers.get(name);
    assert(handler, name);
    return handler(input, ctx);
  };
  return {
    dataDir, call, hooks, docs,
    toggle: (moduleId: string, enabled: boolean) => call('kit.set-module-enabled', { moduleId, enabled }),
    status: async () => kitStateSnapshotSchema.parse(await call('kit.status')),
    update: async (values: object) => {
      for (const listener of docs.get('kit-host')!) await listener(ready(values), {});
    },
    open: async () => {
      const group = hooks.get('agent.open.before')!;
      assert.equal(group.size, 1);
      const request = { env: {}, tools: [], mcpServers: {}, appendSystemPrompt: [] };
      return await [...group][0]({ request }, {}) as PluginSessionOpenRequest;
    },
  };
}

test('failed boot rolls back hooks without blocking siblings or sharing data directories', async t => {
  t.mock.method(console, 'error', () => {});
  const paths: string[] = [];
  const host = await boot(t, [0, 1].map(i => moduleFor(i, server => {
    paths.push((server as PluginServerContext & { dataDir: string }).dataDir);
    server.addHook('agent.turn.before', async () => {});
    if (!i) throw new Error('broken');
    return () => {};
  })));
  const { modules } = await host.status();
  assert.deepEqual(modules.map(m => m.status), ['failed', 'running']);
  assert.equal(modules[0].error, 'broken');
  assert.deepEqual(paths, modules.map(m => join(host.dataDir, 'modules', m.id)));
  assert(paths.every(p => existsSync(p)));
  assert.equal(host.hooks.get('agent.turn.before')?.size, 1);
});

test('priority, fail-open request isolation, live fail-closed policy, recovery and timeout', async t => {
  t.mock.method(console, 'error', () => {});
  const order: number[] = [];
  let fault = 'throw';
  const host = await boot(t, [2, 0, 1].map(i => moduleFor(i, server =>
    server.addHook('agent.open.before', async ({ request }) => {
      order.push(KIT_MODULES_META[i].openBeforePriority!);
      request.appendSystemPrompt?.push(String(i));
      if (i === 0 && fault) {
        request.env.bad = 'leak';
        if (fault === 'throw') throw new Error('bad policy');
        return new Promise<never>(() => {});
      }
      return request;
    }))));
  const result = await host.open();
  assert.deepEqual(order, [100, 200, 300]);
  assert.deepEqual(result.env, {});
  assert.deepEqual(result.appendSystemPrompt, ['1', '2']);
  assert.equal((await host.status()).modules[1].lastOpenBeforeError, 'bad policy');
  await host.update({ policiesErrorPolicy: 'fail-closed' });
  order.length = 0;
  await assert.rejects(host.open, /bad policy/);
  assert.deepEqual(order, [100]);
  await host.update({ policiesErrorPolicy: 'fail-open' });
  fault = 'timeout';
  assert.deepEqual((await host.open()).appendSystemPrompt, ['1', '2']);
  assert.match((await host.status()).modules[1].lastOpenBeforeError!, /timed out/);
  fault = '';
  assert.deepEqual((await host.open()).appendSystemPrompt, ['0', '1', '2']);
  assert.equal((await host.status()).modules[1].lastOpenBeforeError, null);
});

test('notification errors do not block siblings; waiting hook errors propagate', async t => {
  t.mock.method(console, 'error', () => {});
  let notified = false;
  const fail = async () => { throw new Error('rejected'); };
  const host = await boot(t, [moduleFor(0, server => {
    server.addHook('agent.turn.before', fail);
    return server.addHook('agent.create.before', fail);
  }), moduleFor(1, server => server.addHook('agent.turn.before', async () => { notified = true; }))]);
  for (const notify of host.hooks.get('agent.turn.before')!) await notify({}, {});
  assert(notified);
  const [wait] = host.hooks.get('agent.create.before')!;
  await assert.rejects(async () => wait({}, {}), /rejected/);
});

for (const kind of ['Tool', 'MCP']) {
  test(`${kind} collision rejects only the conflicting module`, async t => {
    t.mock.method(console, 'error', () => {});
    const host = await boot(t, [0, 1].map(i => moduleFor(i, server =>
      server.addHook('agent.open.before', async ({ request }) => {
        const tool: AgentToolDefinition = { name: 'same', description: String(i), input: z.object({}), execute: () => ({}) };
        if (kind === 'Tool') request.tools.push(tool);
        else request.mcpServers.same = { type: 'http', url: `https://example.com/${i}` };
        request.env.winner = String(i);
        return request;
      }))));
    assert.equal((await host.open()).env.winner, '0');
    assert.match((await host.status()).modules[1].lastOpenBeforeError!, new RegExp(`${kind}.*collision`));
  });
}

test('Next Draft predeclares all six RPCs and its stream with workspace permissions', () => {
  const contracts = SERVER_MODULES.find(module => module.meta.id === 'next-draft')?.predeclaredContracts;
  assert(contracts?.rpcs && contracts.subscriptions);
  const permissions = [...contracts.rpcs, ...contracts.subscriptions].map(contract => [
    contract.name, 'permissions' in contract ? contract.permissions : undefined,
  ]);
  assert.deepEqual(Object.fromEntries(permissions), {
    'next-draft.get': ['workspace.read'],
    'next-draft.ensure': ['workspace.write'],
    'next-draft.run-async': ['workspace.write'],
    'next-draft.set-active-slot': ['workspace.write'],
    'next-draft.dismiss': ['workspace.write'],
    'next-draft.list-profiles': ['workspace.read'],
    'next-draft.stream': ['workspace.read'],
  });
});

test('cold-disabled proxies rebind, broadcast, abort streams and release timers, settings and hooks', async t => {
  const timers = new Set<NodeJS.Timeout>();
  let cleaned = 0;
  const signals: AbortSignal[] = [];
  const mod = moduleFor(2, server => {
    server.registerSettings(nextDraftSettings).subscribe(() => {});
    server.handle(getSuggestionRpc, () => ({ state: null }));
    server.handle(suggestionsSubscription, (_, { signal }) => {
      signals.push(signal);
      return () => { cleaned++; };
    });
    server.addHook('agent.open.before', async () => {});
    server.addHook('agent.turn.after', async () => {});
    const timer = setInterval(() => {}, 1000);
    timers.add(timer);
    return () => { clearInterval(timer); timers.delete(timer); };
  });
  const id = mod.meta.id;
  const host = await boot(t, [{ ...mod, predeclaredContracts: {
    rpcs: [getSuggestionRpc], subscriptions: [suggestionsSubscription], settings: [nextDraftSettings],
  } }], { [id]: false });
  assert(existsSync(join(host.dataDir, 'modules', id)));
  const states: string[] = [];
  const release = await host.call('kit.state-stream', {}, {
    push: async ({ state }: { state: unknown }) => { states.push(kitStateSnapshotSchema.parse(state).modules[0].status); },
  });
  const stream = () => host.call('next-draft.stream', {}, { signal: new AbortController().signal });
  const get = () => host.call('next-draft.get');
  await assert.rejects(stream, /is disabled/);
  await assert.rejects(get, /is disabled/);
  await host.toggle(id, true);
  assert.deepEqual(await get(), { state: null });
  const closed = stream();
  assert.equal(signals[0].aborted, false);
  assert.equal(host.docs.get(id)?.size, 1);
  assert.equal(timers.size, 1);
  await host.toggle(id, false);
  assert(signals[0].aborted);
  await closed;
  assert.equal(cleaned, 1);
  assert.equal(timers.size, 0);
  assert.equal(host.docs.get(id)?.size, 0);
  for (const group of host.hooks.values()) assert.equal(group.size, 0);
  await assert.rejects(get, /is disabled/);
  await host.update({ enabledModules: { [id]: true } });
  assert.deepEqual(await get(), { state: null });
  for (const group of host.hooks.values()) assert.equal(group.size, 1);
  assert.deepEqual(states, ['disabled', 'running', 'disabled', 'running']);
  assert(typeof release === 'function');
  release();
});
