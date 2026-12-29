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
        if (type === 'get_daemon_config_request') respond({ config: { agentProfiles: [], mcp: { injectIntoAgents: false } } });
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
    assert.deepEqual(initial.modules.map(m => m.id), ['agent-policies', 'ref-fork', 'next-draft', 'exporter']);
    for (const m of initial.modules) {
      assert.equal(m.status, 'running', m.error ?? m.id);
      assert.equal(m.dataDir, join(home, 'data', id, 'modules', m.id));
    }
    assert.equal((await invoke('settings.export-defaults.read')).status, 'ready');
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
      if (enabled) assert.deepEqual(await get(), { suggestion: null });
      else {
        await assert.rejects(get, /disabled/);
        assert.equal(await closed, undefined);
        assert.deepEqual(events, [{ type: 'snapshot', suggestions: [] }]);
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
  } finally {
    await runtime.stopAll();
  }
});
