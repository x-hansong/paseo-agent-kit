import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { NEXT_DRAFT_SYSTEM_INSTRUCTION } from '../server/modules/next-draft/prompt.ts';
import { kitStateSnapshotSchema } from '../shared/host/types.ts';

const { paseoPlugins } = await import(new URL('../scripts/check-kit.mjs', import.meta.url).href);
const plugins = paseoPlugins();

test('real Paseo compiler, PluginRuntime, open hook and live Next Draft toggles', {
  skip: plugins ? false : 'global Paseo CLI not installed', timeout: 60000,
}, async t => {
  const home = mkdtempSync(join(tmpdir(), 'kit-paseo-'));
  const env = { ...process.env };
  t.after(() => {
    process.env = env;
    rmSync(home, { recursive: true, force: true });
  });
  Object.assign(process.env, {
    HOME: home, PASEO_HOME: home, XDG_CONFIG_HOME: join(home, 'config'),
    XDG_CACHE_HOME: join(home, 'cache'), PI_CODING_AGENT_DIR: join(home, 'pi'),
  });
  const version = '0.23.0';
  const id = 'paseo-agent-kit';
  const { compileDirectoryPlugin } = await import(join(plugins, 'compiler-build.js'));
  const { PluginRuntime } = await import(join(plugins, 'runtime.js'));
  const { createTestSessionHost } = await import(join(plugins, 'test-fixtures/test-session-host.js'));
  const pino = createRequire(join(plugins, 'runtime.js'))('pino');
  const bundles = await compileDirectoryPlugin(process.cwd(), version);
  assert.ok(bundles.serverBundle && bundles.clientBundle);
  // Paseo's test host handles hello only. Policies also queries the daemon on open.
  const host = createTestSessionHost(version);
  interface Socket {
    on(event: 'message', listener: (frame: string | Buffer) => void): void;
    send(frame: string): void;
  }
  const sessionHost = {
    ...host,
    attachPluginSocket(plugin: string, socket: Socket) {
      socket.on('message', frame => {
        if (typeof frame !== 'string') return;
        const request = JSON.parse(frame).message;
        const { type, requestId } = request ?? {};
        const respond = (payload: object) => socket.send(JSON.stringify({
          type: 'session', message: { type: type.replace('_request', '_response'), payload: { requestId, ...payload } },
        }));
        if (type === 'get_daemon_config_request') respond({ config: {
          agentProfiles: [{ id: 'sol', name: 'Sol', provider: 'codex' }], mcp: { injectIntoAgents: false },
        } });
        if (type === 'fetch_agent_request') respond({ agent: null, error: null });
        if (type === 'fetch_agent_timeline_request') respond({
          agentId: request.agentId, agent: null, direction: 'tail', projection: 'projected', epoch: 'test',
          reset: false, staleCursor: false, gap: false, window: { minSeq: 1, maxSeq: 1, nextSeq: 2 },
          startCursor: null, endCursor: null, hasOlder: false, hasNewer: false, error: null,
          entries: [{
            provider: 'codex', turnId: 'legacy', timestamp: new Date().toISOString(), seqStart: 1, seqEnd: 1,
            sourceSeqRanges: [], collapsed: [], item: { type: 'assistant_message', text: 'Shall I run tests?' },
          }],
        });
        if (type === 'get_providers_snapshot_request') respond({ entries: [], generatedAt: new Date().toISOString() });
      });
      return host.attachPluginSocket(plugin, socket);
    },
  };
  const runtime = new PluginRuntime(pino({ level: 'warn' }), version, {
    sessionHost, dataDirectory: join(home, 'data'),
    settingsDirectory: join(home, 'settings'),
  });
  try {
    await runtime.startPlugin(id, process.cwd());
    const invoke = (name: string, input = {}) => runtime.invoke(id, name, input);
    const status = async () => kitStateSnapshotSchema.parse(await invoke('kit.status'));
    const initial = await status();
    assert.deepEqual(initial.modules.map(m => m.id), ['agent-policies', 'ref-fork', 'next-draft', 'exporter', 'prompt-manager']);
    for (const m of initial.modules) {
      assert.equal(m.status, 'running', m.error ?? m.id);
      assert.equal(m.dataDir, join(home, 'data', id, 'modules', m.id));
    }
    assert.equal((await invoke('settings.export-defaults.read')).status, 'ready');
    const savedPrompt = await invoke('prompts.save', {
      name: 'Smoke Review',
      content: '# Smoke Review\n\nReview {{target}} carefully.',
      revision: null,
    });
    assert.equal(savedPrompt.id, 'smoke-review');
    assert.equal((await invoke('prompts.list', {})).length, 1);
    assert.equal((await invoke('kit.set-module-enabled', { moduleId: 'prompt-manager', enabled: false })).status, 'disabled');
    await assert.rejects(() => invoke('prompts.list', {}), /disabled/);
    assert.equal((await invoke('kit.set-module-enabled', { moduleId: 'prompt-manager', enabled: true })).status, 'running');
    const restoredPrompt = await invoke('prompts.read', { id: 'smoke-review' });
    assert.equal(restoredPrompt.title, 'Smoke Review');
    assert.match(restoredPrompt.content, /Review \{\{target\}\} carefully\./);
    assert(runtime.hasHook('agent.open.before'));
    const stream = () => runtime.startSubscription(id, 'next-draft.stream', {});
    const subscription = stream();
    await subscription.ready;
    const events: unknown[] = [];
    const closed = new Promise<string | undefined>(resolve => {
      subscription.attach({ event: (event: unknown) => events.push(event), closed: resolve });
    });
    for (const enabled of [true, false, true]) {
      const result = await invoke('kit.set-module-enabled', { moduleId: 'next-draft', enabled });
      assert.equal(result.status, enabled ? 'running' : 'disabled');
      const agentId = 'test-agent';
      const get = () => invoke('next-draft.get', { agentId });
      if (enabled) {
        assert.deepEqual(await get(), { state: null });
        const profiles = await invoke('next-draft.list-profiles');
        assert.equal(profiles.resolvedDefault.name, 'Sol');
        assert.equal(profiles.profiles.length, 1);
      } else {
        await assert.rejects(get, /disabled/);
        assert.equal(await closed, undefined);
        assert.deepEqual(events, [{ type: 'snapshot', states: [] }]);
        for (const method of ['ensure', 'run-async', 'dismiss', 'set-active-slot', 'list-profiles']) {
          await assert.rejects(invoke(`next-draft.${method}`, { agentId, slot: 'primary' }), /disabled/);
        }
        await assert.rejects(stream().ready, /disabled/);
      }
      const opened = await runtime.sessionAttachments.open({
        agentId, workspaceId: null, provider: 'codex', cwd: home, reason: 'create', purpose: 'interactive',
        title: null, background: false, labels: {}, metadata: {}, env: {}, tools: [], mcpServers: {},
        capabilities: { appendSystemPrompt: true, tools: true, mcpServers: true, disabledTools: [] },
      });
      assert.equal(opened.appendSystemPrompt?.includes(NEXT_DRAFT_SYSTEM_INSTRUCTION) ?? false, enabled);
      for (const m of (await status()).modules) assert.equal(m.lastOpenBeforeError, null);
    }
    const agentId = 'legacy-agent';
    const live = stream();
    await live.ready;
    const updates: unknown[] = [];
    const ended = new Promise<void>(resolve => {
      live.attach({ event: (event: unknown) => updates.push(event), closed: () => resolve() });
    });
    const { state } = await invoke('next-draft.ensure', { agentId });
    assert.equal(state.primary.text, 'Run tests');
    assert.equal(state.asyncStatus, 'idle');
    assert.deepEqual(await invoke('next-draft.dismiss', { agentId, turnId: 'legacy' }), { cleared: true });
    for (const enabled of [false, true]) {
      await invoke('kit.set-module-enabled', { moduleId: 'next-draft', enabled });
    }
    await ended;
    const restored = await invoke('next-draft.get', { agentId });
    assert.deepEqual(updates, [
      { type: 'snapshot', states: [] },
      { type: 'upsert', state },
      { type: 'upsert', state: restored.state },
    ]);
    assert.equal(restored.state.dismissedTurnId, 'legacy');
    assert.deepEqual(restored.state.primary, state.primary);
  } finally {
    await runtime.stopAll();
  }
});
