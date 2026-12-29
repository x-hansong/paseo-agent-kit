import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import type { PluginRpcContract, SubscriptionEvent } from '@getpaseo/plugin';
import type { ZodType } from 'zod';
import type { PluginHookContext, PluginServerContext } from '@getpaseo/plugin/server';
import { AsyncPredictionWorker } from '../server/modules/next-draft/async-worker.ts';
import contribute from '../server/modules/next-draft/entry.ts';
import { extractLocalFallback } from '../server/modules/next-draft/fallback.ts';
import { parseAsyncModelOutput, parseInlineNextTag } from '../server/modules/next-draft/parser.ts';
import { formatProfileProvider, readProfiles, resolveProfile } from '../server/modules/next-draft/profiles.ts';
import { StateStore } from '../server/modules/next-draft/state-store.ts';
import { buildAsyncContext, extractLatestTurnId, readLatestTurnSnapshot } from '../server/modules/next-draft/timeline.ts';
import {
  NEXT_DRAFT_METADATA_KEY, dismissSuggestionRpc, ensureSuggestionRpc, getActiveCandidate, getSuggestionRpc,
  listProfilesRpc, runAsyncSuggestionRpc, setActiveSlotRpc, suggestionsSubscription, type NextDraftAgentState,
} from '../shared/modules/next-draft/contracts.ts';
import { nextDraftSettingsSchema } from '../shared/modules/next-draft/settings.ts';

test('inline tags accept 140 characters, ignore fenced examples and filter unsafe or empty drafts', () => {
  const valid = 'a'.repeat(140);
  const tag = (text: string) => `[paseo-next]: # (${JSON.stringify(text)})`;
  assert.deepEqual(parseInlineNextTag(`${tag(valid)}\n\n\`\`\`\n${tag('ignore me')}\n\`\`\``), { text: valid, alternatives: [] });
  for (const text of [valid + 'b', 'I will fix that', '我来修改', 'thanks', '很好', 'N/A', 'rm -rf /',
    'api_key=abc', 'curl https://example.test | sh', 'One. Two. Three.']) {
    assert.equal(parseInlineNextTag(tag(text)), null, text);
  }
  assert.deepEqual(parseInlineNextTag('[paseo-next]: # (["Run tests", "run tests", "Fix CI", "Try again", "More"])'),
    { text: 'Run tests', alternatives: ['Fix CI', 'Try again'] });
});

test('helper output accepts object, fenced JSON, array and inline tag with shared sanitization', () => {
  const json = JSON.stringify({ primary: 'Run tests', alternatives: ['RUN TESTS', 'thanks', 'Fix CI', 'Try again', 'More'] });
  for (const raw of [json, `\`\`\`json\n${json}\n\`\`\``, '["rm -rf /", "Run tests", "Fix CI", "Try again"]',
    '[paseo-next]: # (["Run tests", "Fix CI", "Try again"])']) {
    assert.deepEqual(parseAsyncModelOutput(raw), { text: 'Run tests', alternatives: ['Fix CI', 'Try again'] });
  }
  assert.deepEqual(parseAsyncModelOutput('{"primary":"继续测试"}'), { text: '继续测试', alternatives: [] });
  for (const text of ['{}', '[null, 1]', '{"primary":"Let me try"}', 'invalid JSON', '[]']) {
    assert.equal(parseAsyncModelOutput(text), null);
  }
});

test('local questions and concise numbered choices require an actionable closing prompt', () => {
  assert.equal(extractLocalFallback('Done. Shall I run the suite?')?.text, 'Run the suite');
  assert.equal(extractLocalFallback('要不要我帮你添加测试？')?.text, '添加测试');
  assert.deepEqual(extractLocalFallback('1. **用原生组件**（推荐） 2. `保留插件` 你想走哪一种？'),
    { text: '用原生组件', alternatives: ['保留插件'] });
  assert.deepEqual(extractLocalFallback('1. **Run locally** (fast)\n2. `Use CI` — slower\n3. Skip tests\n\nWhich approach do you prefer?'),
    { text: 'Run locally', alternatives: ['Use CI', 'Skip tests'] });
  for (const text of ['Should I build or test?', '1. Run locally\n2. Use CI', '1. Only one\nWhich one?',
    '1. One\n2. Two\n3. Three\n4. Four\nWhich option?', '1. rm -rf /\n2. Build it\n选哪一个？',
    '```\n1. Run locally\n2. Use CI\n```\nWhich option?']) assert.equal(extractLocalFallback(text), null);
});

const sol = { id: 's', name: 'Sol', provider: 'pi', model: 'model', thinkingOptionId: 'high', modeId: 'ask', options: { fast: true } };
const other = { ...sol, id: 'o', name: 'Other', provider: 'codex/other' };

test('profiles prefer an exact ID, then trimmed name defaulting to Sol; provider has a single model', () => {
  const profiles = [other, sol];
  assert.equal(resolveProfile(profiles), sol);
  assert.equal(resolveProfile(profiles, { profileId: 'o', profileName: 'Sol' }), other);
  assert.equal(resolveProfile(profiles, { profileId: 'missing', profileName: ' sOL ' }), sol);
  assert.equal(resolveProfile([other]), null);
  assert.equal(formatProfileProvider(sol), 'pi/model');
  assert.equal(formatProfileProvider(other), 'codex/other');
  assert.equal(formatProfileProvider({ ...sol, model: null }), 'pi');
  const settings = nextDraftSettingsSchema.parse({ asyncTimeoutMs: 1, asyncProfileId: 123 });
  assert.equal(settings.asyncProfileName, 'Sol');
  assert.equal(settings.asyncProfileId, null);
  assert.equal(settings.asyncTimeoutMs, 20000);
  assert.equal(settings.asyncThinkingOverride, 'low');
  assert(settings.showDesktopFooter && settings.showManualTriggerOnEmpty && settings.asyncFallbackEnabled);
});

function directory(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'kit-next-draft-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

type Paseo = PluginHookContext['paseo'];
type Create = Parameters<Paseo['agents']['create']>[0];
const message = (text: string, turnId = 't', type = 'assistant_message') => ({ turnId, item: { type, text } });

function host() {
  const created: Create[] = [];
  const archived: number[] = [];
  const fetches: unknown[] = [];
  const metadata: Record<string, unknown> = {};
  const controls = {
    profiles: [sol, other],
    entries: [message('Fix CI', 't', 'user_message'), message('The build failed.')],
    status: 'idle',
    labels: {} as Record<string, string>,
    output: '{"primary":"Show the failure","alternatives":["Retry CI"]}',
    timeline: async () => controls.entries,
    wait: async (_id: number, _timeout: number) => ({ status: 'idle' }),
    config: async () => ({ config: { agentProfiles: controls.profiles } }),
    write: async (patch: object) => { Object.assign(metadata, patch); },
    refresh: async () => ({ agent: { metadata } }),
  };
  const paseo = {
    config: { get: () => controls.config() },
    agents: {
      ref: () => ({
        refresh: () => controls.refresh(),
        setMetadata: (patch: object) => controls.write(patch),
        timeline: { refetch: async (opts: unknown) => {
          fetches.push(opts);
          return { entries: await controls.timeline(), agent: { status: controls.status, provider: 'pi', labels: controls.labels } };
        } },
      }),
      create: async (options: Create) => {
        const id = created.push(options);
        return {
          id: `helper-${id}`,
          waitForFinish: (timeout: number) => controls.wait(id, timeout),
          timeline: { refetch: async (opts: unknown) => {
            assert.deepEqual(opts, { direction: 'tail', limit: 1, wholeTurns: true });
            return { entries: [message('Working...'), message(controls.output)] };
          } },
          archive: async () => { archived.push(id); },
        };
      },
    },
  } as unknown as Paseo;
  return { paseo, controls, created, archived, fetches, metadata };
}

test('config RPC failure falls back to daemon or top-level profiles and ignores malformed rows', async t => {
  const home = directory(t);
  const old = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  t.after(() => {
    if (old === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = old;
  });
  const { controls, paseo } = host();
  controls.config = async () => { throw new Error('unsupported'); };
  writeFileSync(join(home, 'config.json'), JSON.stringify({ daemon: { agentProfiles: [null, sol] }, agentProfiles: [other] }));
  assert.deepEqual(await readProfiles(paseo), [sol]);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ agentProfiles: [{ id: '1', name: 'Lite', provider: 'pi' }] }));
  assert.deepEqual(await readProfiles(paseo), [{ id: '1', name: 'Lite', provider: 'pi', model: null, thinkingOptionId: null }]);
});

test('timeline retries only an empty expected turn and never uses an older reply for it', async () => {
  const { controls, paseo, fetches } = host();
  controls.timeline = async () => fetches.length === 1 ? [message('old', 'old')] : [message('new')];
  const snapshot = await readLatestTurnSnapshot(paseo, 'a', 't', { retryDelayMs: 0 });
  assert.equal(snapshot.assistantText, 'new');
  assert.equal(snapshot.turnId, 't');
  assert.deepEqual(fetches, Array(2).fill({ direction: 'tail', limit: 1, wholeTurns: true }));
  controls.timeline = async () => [];
  assert.equal((await readLatestTurnSnapshot(paseo, 'a')).turnId, null);
  assert.equal(fetches.length, 3);
  assert.equal((await readLatestTurnSnapshot(paseo, 'a', 't', { retryDelayMs: 0 })).assistantText, '');
  assert.equal(fetches.length, 5);
});

test('context keeps the last three exchanges and tail, strips tools, reasoning and large code', () => {
  const rows: unknown[] = ['old', 'two', 'three', 'last'].flatMap(id => [
    message(`question ${id}`, id, 'user_message'), message('secret', id, 'reasoning'),
    message('tool', id, 'tool_call'), message(`reply ${id}`, id),
  ]);
  rows.push({ turnId: 'last', item: { type: 'assistant_message', content: [
    { type: 'text', text: `\`\`\`ts\n${'x'.repeat(500)}\n\`\`\`\nfinal reply` }, { type: 'image' },
  ] } }, message('internal', 'later', 'reasoning'));
  assert.equal(extractLatestTurnId(rows), 'last');
  const context = buildAsyncContext(rows);
  assert.doesNotMatch(context, /old|secret|tool|internal|xxx/);
  assert.match(context, /question two[\s\S]*reply last[\s\S]*\[code truncated\]/);
  assert.equal(buildAsyncContext(rows, 11), 'final reply');
});

function record(agentId = 'a'): NextDraftAgentState {
  return {
    schemaVersion: 1, agentId, turnId: 't', updatedAt: 1, activeSlot: 'async', asyncStatus: 'running', dismissedTurnId: null,
    primary: { id: '1', source: 'inline-tag', text: 'One', alternatives: [], createdAt: 1 },
    asyncDraft: { id: '2', source: 'async-profile', text: 'Two', alternatives: [], createdAt: 2 },
  };
}

test('disk and metadata restore both slots, reset interrupted work and preserve dismissal', async t => {
  const dir = directory(t);
  const { paseo, metadata } = host();
  const store = new StateStore(dir);
  const original = record();
  await store.upsert(original, paseo);
  assert.deepEqual(metadata[NEXT_DRAFT_METADATA_KEY], original);
  await store.dispose();
  assert.deepEqual(readdirSync(dir), ['states.json']);
  const restored = new StateStore(dir);
  assert.deepEqual(restored.get('a'), { ...original, asyncStatus: 'idle' });
  assert.equal(await restored.dismiss('a', 'stale', paseo), false);
  assert.equal(getActiveCandidate(restored.get('a'))?.text, 'Two');
  assert.equal(await restored.dismiss('a', 't', paseo), true);
  assert.equal(getActiveCandidate(restored.get('a')), null);
  assert.deepEqual(restored.get('a')?.primary, original.primary);
  assert.deepEqual(restored.get('a')?.asyncDraft, original.asyncDraft);
  await restored.flush();
  const otherHost = new StateStore(directory(t));
  assert.deepEqual(await otherHost.readPersistedOrMetadata('a', paseo), restored.get('a'));
  assert.equal(await otherHost.readPersistedOrMetadata('wrong', paseo), null);
  await otherHost.clear('a', paseo);
  assert.equal(metadata[NEXT_DRAFT_METADATA_KEY], null);
  await otherHost.dispose();
  await restored.dispose();
  assert.equal(new StateStore(dir).get('a')?.dismissedTurnId, 't');
});

test('older hosts still persist drafts and emit changes; recently read agents survive LRU eviction', async t => {
  const dir = directory(t);
  const store = new StateStore(dir);
  const { controls, paseo } = host();
  controls.write = async () => { throw new Error('Update the host to use metadata'); };
  const events: unknown[] = [];
  store.subscribe(event => events.push(event));
  await store.upsert(record(), paseo);
  await store.clear('a', paseo);
  assert.deepEqual(events, [{ type: 'upsert', state: record() }, { type: 'clear', agentId: 'a' }]);
  for (let i = 0; i < 500; i++) await store.upsert(record(String(i)));
  store.get('0');
  await store.upsert(record('last'), paseo);
  await store.dispose();
  const restored = new StateStore(dir);
  assert.equal(restored.list().length, 500);
  assert(restored.get('last') && restored.get('0'));
  assert.equal(restored.get('1'), null);
});

test('clear invalidates concurrent metadata reads and follows pending writes', async t => {
  const store = new StateStore(directory(t));
  const { controls, paseo, metadata } = host();
  controls.refresh = async () => {
    await tick();
    return { agent: { metadata: { [NEXT_DRAFT_METADATA_KEY]: record() } } };
  };
  const reads = [store.readPersistedOrMetadata('a', paseo), store.readPersistedOrMetadata('a', paseo)];
  controls.write = async patch => {
    if (Object.values(patch)[0]) await tick();
    Object.assign(metadata, patch);
  };
  await Promise.all([store.upsert(record(), paseo), store.clear('a', paseo)]);
  assert.deepEqual(await Promise.all(reads), [null, null]);
  assert.equal(store.get('a'), null);
  assert.equal(metadata[NEXT_DRAFT_METADATA_KEY], null);
  await store.dispose();
});

function prediction(paseo: Paseo, agentId = 'a'): Parameters<AsyncPredictionWorker['run']>[0] {
  return { paseo, agentId, turnId: 't', profile: sol, thinkingOverride: 'low', timeoutMs: 20000, recentContext: 'Fix CI' };
}

test('worker runs two helpers at most, shares duplicate requests, and cancels queued and active jobs', async t => {
  const dir = directory(t);
  const worker = new AsyncPredictionWorker(dir);
  const { controls, paseo, created, archived } = host();
  const finish = new Map<number, () => void>();
  controls.wait = id => new Promise(resolve => finish.set(id, () => resolve({ status: 'idle' })));
  const first = worker.run(prediction(paseo));
  assert.equal(worker.run(prediction(paseo)), first);
  const second = worker.run(prediction(paseo, 'b'));
  const third = worker.run(prediction(paseo, 'c'));
  const fourth = worker.run(prediction(paseo, 'd'));
  await tick();
  assert.equal(created.length, 2);
  worker.cancelAgent('d');
  await assert.rejects(fourth, /cancelled/);
  assert.equal(created[0].background, true);
  assert.equal(created[0].cwd, dir);
  assert.equal(created[0].title, 'Next Draft (Sol)');
  assert.deepEqual(created[0].labels, { 'paseo.nextDraft.helper': 'true' });
  const config = created[0].config;
  assert.equal(config.provider, 'pi/model');
  assert.equal(config.modeId, 'ask');
  assert.deepEqual(config.options, { fast: true });
  assert.equal(config.thinkingOptionId, 'low');
  assert.deepEqual(config.mcpServers, {});
  assert.deepEqual(config.toolPolicy, { preapproved: [], unmatched: 'deny', denyMessage: 'Tools are disabled for Next Draft helper. Output JSON only.' });
  finish.get(1)?.();
  assert.equal((await first).text, 'Show the failure');
  await tick();
  assert.equal(created.length, 3);
  worker.cancelAgent('b');
  await assert.rejects(second, /cancelled/);
  const cancelled = assert.rejects(third, /cancelled/);
  await worker.dispose();
  await cancelled;
  assert.deepEqual(archived, [1, 2, 3]);
});

test('helpers archive on provider errors, timeout, invalid output and successful retries', async t => {
  const worker = new AsyncPredictionWorker(directory(t));
  const { controls, paseo, created, archived } = host();
  const input = prediction(paseo);
  controls.wait = async () => { throw new Error('provider failed'); };
  await assert.rejects(worker.run(input), /provider failed/);
  controls.wait = async () => ({ status: 'timeout' });
  await assert.rejects(worker.run(input), /timeout/);
  controls.wait = () => new Promise(() => {});
  await assert.rejects(worker.run({ ...input, timeoutMs: 10 }), /timeout/);
  controls.wait = async () => ({ status: 'idle' });
  controls.output = 'invalid';
  await assert.rejects(worker.run(input), /No valid/);
  controls.output = '["Test again"]';
  assert.equal((await worker.run({ ...input, thinkingOverride: 'profile' })).text, 'Test again');
  assert.equal(created.at(-1)?.config.thinkingOptionId, 'high');
  assert.deepEqual(archived, [1, 2, 3, 4, 5]);
  await worker.dispose();
});

type Handler = (input: unknown, context: unknown) => unknown;
function pipeline(t: TestContext, settings = {}) {
  const dataDir = directory(t);
  const sdk = host();
  const handlers = new Map<string, Handler>();
  const stop = contribute({
    dataDir,
    registerSettings: () => ({ read: async () => ({ status: 'ready', values: nextDraftSettingsSchema.parse(settings) }) }),
    handle: ({ name }: { name: string }, handler: Handler) => handlers.set(name, handler),
    addHook: (name: string, handler: Handler) => {
      handlers.set(name, handler);
      return () => handlers.delete(name);
    },
  } as unknown as PluginServerContext);
  t.after(stop);
  const invoke = async (name: string, input: unknown, context = {}) => {
    const handler = handlers.get(name);
    assert(handler, name);
    return handler(input, { paseo: sdk.paseo, ...context });
  };
  const rpc = async <T>(contract: PluginRpcContract<ZodType, ZodType<T>>, input: unknown = { agentId: 'a' }) => {
    const result = await invoke(contract.name, contract.input.parse(input));
    return contract.output.parse(result);
  };
  const agent = { id: 'a', provider: 'pi', background: false };
  const after = (turnId = 't') => invoke('agent.turn.after', { agent, turnId, outcome: { kind: 'completed' } });
  const get = async () => (await rpc(getSuggestionRpc)).state;
  return { ...sdk, rpc, invoke, agent, after, get };
}

test('completed inline and local hits skip helpers, background and labelled requests skip injection', async t => {
  const p = pipeline(t);
  for (const request of [{ background: true }, { labels: { 'paseo.nextDraft.helper': 'true' } }]) {
    assert.equal(await p.invoke('agent.open.before', { request }), undefined);
  }
  await p.invoke('agent.turn.after', { agent: { ...p.agent, background: true }, outcome: { kind: 'completed' }, turnId: 't' });
  await p.invoke('agent.turn.after', { agent: p.agent, outcome: { kind: 'failed' }, turnId: 't' });
  assert.equal(p.fetches.length, 0);
  p.controls.entries = [message('[paseo-next]: # ("Run tests")')];
  await p.after();
  assert.equal((await p.get())?.diagnostic, 'inline-ok');
  await p.invoke('agent.turn.before', { agent: p.agent });
  assert.equal(await p.get(), null);
  p.controls.entries = [message('Should I fix CI?', 't2')];
  await p.after('t2');
  const state = await p.get();
  assert.equal(state?.diagnostic, 'fallback-ok');
  assert.equal(getActiveCandidate(state)?.text, 'Fix CI');
  assert.equal(p.created.length, 0);
});

test('Stage 1 miss streams running then Sol prediction and clear, scoped to one agent', async t => {
  const p = pipeline(t);
  const events: SubscriptionEvent<typeof suggestionsSubscription>[] = [];
  const controller = new AbortController();
  await p.invoke(suggestionsSubscription.name, { agentId: 'a' }, {
    signal: controller.signal, push: async (e: unknown) => { events.push(suggestionsSubscription.event.parse(e)); },
  });
  await p.after();
  const state = await p.get();
  assert.equal(state?.primary, null);
  assert.equal(state?.diagnostic, 'no-tag');
  assert.equal(state?.activeSlot, 'async');
  assert.equal(state?.asyncDraft?.profileName, 'Sol');
  assert.equal(getActiveCandidate(state)?.source, 'async-profile');
  assert.deepEqual(p.fetches, [1, 40].map(limit => ({ direction: 'tail', limit, wholeTurns: true })));
  assert.match(p.created[0].prompt ?? '', /Fix CI[\s\S]*The build failed/);
  assert.deepEqual(p.archived, [1]);
  await p.invoke('agent.archive.after', { agent: { id: 'other' } });
  await p.invoke('agent.archive.after', { agent: p.agent });
  controller.abort();
  await p.invoke('agent.turn.before', { agent: p.agent });
  assert.deepEqual(events.map(e => e.type === 'upsert' ? e.state.asyncStatus : e.type), ['snapshot', 'idle', 'running', 'idle', 'clear']);
  assert.equal(await p.get(), null);
});

test('ensure recovers legacy turns without prediction, manual comparison preserves baseline and dismissal', async t => {
  const p = pipeline(t, { asyncProfileId: 'o', asyncFallbackEnabled: false });
  p.controls.status = 'closed';
  const profiles = await p.rpc(listProfilesRpc, {});
  assert.equal(profiles.resolvedDefault?.name, 'Other');
  assert(!('options' in profiles.profiles[0]));
  assert.equal((await p.rpc(ensureSuggestionRpc)).state?.primary, null);
  p.controls.entries = [message('Shall I retry the build?', 'next')];
  const { state } = await p.rpc(ensureSuggestionRpc);
  assert.equal(state?.primary?.text, 'Retry the build');
  assert.equal(p.created.length, 0);
  assert.deepEqual(await p.rpc(dismissSuggestionRpc, { agentId: 'a', turnId: 't' }), { cleared: false });
  assert.deepEqual(await p.rpc(dismissSuggestionRpc), { cleared: true });
  assert.equal(getActiveCandidate((await p.rpc(ensureSuggestionRpc)).state), null);
  const input = { agentId: 'a', profileName: 'sol' };
  const result = await p.rpc(runAsyncSuggestionRpc, input);
  assert(result.started);
  assert.deepEqual(result.state?.primary, state?.primary);
  assert.equal(result.state?.dismissedTurnId, null);
  assert.equal(result.state?.asyncDraft?.profileName, 'Sol');
  assert.equal(getActiveCandidate(result.state)?.text, 'Show the failure');
  const switched = await p.rpc(setActiveSlotRpc, { agentId: 'a', slot: 'primary' });
  assert.deepEqual(getActiveCandidate(switched.state), state?.primary);
  assert.equal((await p.rpc(runAsyncSuggestionRpc, input)).started, false);
  assert((await p.rpc(runAsyncSuggestionRpc, { ...input, force: true })).started);
  assert.equal(p.created.length, 2);
});

test('manual run on unseen history builds a baseline even if profile resolution or inference fails', async t => {
  const p = pipeline(t);
  p.controls.entries = [message('Shall I test this?')];
  const missing = await p.rpc(runAsyncSuggestionRpc, { agentId: 'a', profileName: 'Missing' });
  assert.equal(missing.started, false);
  assert.equal(missing.state?.asyncStatus, 'failed');
  assert.match(missing.error ?? '', /Missing/);
  p.controls.output = 'thanks';
  const invalid = await p.rpc(runAsyncSuggestionRpc);
  assert.equal(invalid.state?.asyncError, invalid.error);
  assert.equal(invalid.state?.asyncStatus, 'failed');
  assert.equal(getActiveCandidate(invalid.state)?.text, 'Test this');
  assert.deepEqual(p.archived, [1]);
});

test('ensure never auto-runs Sol; disabled fallback and running agents do not start helpers', async t => {
  const p = pipeline(t);
  await p.rpc(ensureSuggestionRpc);
  assert.equal(p.created.length, 0);
  p.controls.status = 'running';
  assert.equal((await p.rpc(runAsyncSuggestionRpc)).started, false);
  const noAsync = pipeline(t, { asyncFallbackEnabled: false });
  await noAsync.after();
  assert.equal((await noAsync.get())?.diagnostic, 'no-tag');
  assert.equal(noAsync.created.length, 0);
});

test('duplicate completion does not restart prediction and a mid-flight dismissal stays dismissed', async t => {
  const p = pipeline(t);
  let finish = () => {};
  p.controls.wait = () => new Promise(resolve => { finish = () => resolve({ status: 'idle' }); });
  const pending = p.after();
  await tick();
  assert.equal((await p.get())?.asyncStatus, 'running');
  await p.after();
  assert.deepEqual(await p.rpc(dismissSuggestionRpc), { cleared: true });
  finish();
  await pending;
  assert.equal(p.created.length, 1);
  const state = await p.get();
  assert.equal(state?.asyncStatus, 'idle');
  assert.equal(state?.asyncDraft?.text, 'Show the failure');
  assert.equal(getActiveCandidate(state), null);
});

test('new turns and archives invalidate pending reads and abort helpers without restoring stale results', async t => {
  const p = pipeline(t);
  p.controls.timeline = async () => { await tick(); return p.controls.entries; };
  const reading = p.after();
  await tick();
  assert.equal(p.fetches.length, 1);
  await p.invoke('agent.turn.before', { agent: p.agent });
  await reading;
  assert.equal(await p.get(), null);
  assert.equal(p.created.length, 0);
  p.controls.timeline = async () => p.controls.entries;
  p.controls.wait = () => new Promise(() => {});
  const predicting = p.after();
  await tick();
  assert.equal((await p.get())?.asyncStatus, 'running');
  await p.invoke('agent.archive.after', { agent: p.agent });
  await predicting;
  assert.deepEqual(p.archived, [1]);
  assert.equal(await p.get(), null);
});

test('profiles with null modeId/thinkingOptionId parse cleanly and skip low thinking override', async t => {
  const { readProfiles } = await import('../server/modules/next-draft/profiles.ts');
  const { AsyncPredictionWorker } = await import('../server/modules/next-draft/async-worker.ts');
  const fakePaseo = {
    config: {
      get: async () => ({
        config: {
          agentProfiles: [
            { id: 'p-null', name: 'Pi-Astra', provider: 'pi', model: 'openai-codex/gpt-6.3-astra', modeId: null, thinkingOptionId: null, options: null },
          ],
        },
      }),
    },
  };
  const profiles = await readProfiles(fakePaseo as never);
  assert.equal(profiles.length, 1);
  assert.equal(profiles[0].name, 'Pi-Astra');
  assert.equal(profiles[0].modeId, undefined);
  assert.equal(profiles[0].thinkingOptionId, null);

  let capturedConfig: Record<string, unknown> | undefined;
  const workerDir = mkdtempSync(join(tmpdir(), 'nd-worker-'));
  t.after(() => rmSync(workerDir, { recursive: true, force: true }));
  const worker = new AsyncPredictionWorker(workerDir);
  const helperPaseo = {
    agents: {
      create: async (opts: { config: Record<string, unknown> }) => {
        capturedConfig = opts.config;
        return {
          waitForFinish: async () => ({ status: 'idle' }),
          timeline: { refetch: async () => ({ entries: [{ turnId: 'h1', item: { type: 'assistant_message', text: '{"primary":"Run check now","alternatives":[]}' } }] }) },
          archive: async () => ({ archivedAt: new Date().toISOString() }),
        };
      },
    },
  };
  const res = await worker.run({
    paseo: helperPaseo as never, agentId: 'a1', turnId: 't1', profile: profiles[0],
    thinkingOverride: 'low', timeoutMs: 5000, recentContext: 'assistant: done',
  });
  assert.equal(res.text, 'Run check now');
  assert.equal(capturedConfig?.thinkingOptionId, undefined);
  await worker.dispose();
});

test('legacy timeline entries without turnId synthesize seq key and manual run works on disabledProviders', async t => {
  const p = pipeline(t, { disabledProviders: ['pi'] });
  p.controls.entries = [{ seq: 42, turnId: null, item: { type: 'assistant_message', text: 'Reply without turnId.' } } as unknown as (typeof p.controls.entries)[number]];
  // Auto ensure skips disabled provider, manual run-async still runs cleanly on seq:42
  assert.equal((await p.rpc(ensureSuggestionRpc)).state, null);
  const res = await p.rpc(runAsyncSuggestionRpc, { agentId: 'a', force: true });
  assert.equal(res.started, true);
  assert.equal(res.state?.turnId, 'seq:42');
  assert.equal(res.state?.asyncDraft?.text, 'Show the failure');
});

test('client space-accept never permanently dismisses on typing and metadata merge prefers newest updatedAt', async () => {
  const { evaluatePromptTransition } = await import('../client/modules/next-draft/space-accept.ts');
  const { mergeDraftStates } = await import('../client/modules/next-draft/store.ts');
  assert.equal(
    evaluatePromptTransition({ prevPrompt: '', nextPrompt: 'h', hasSuggestion: true, isReady: true, spaceAcceptActive: true }),
    'noop',
  );
  assert.equal(
    evaluatePromptTransition({ prevPrompt: '', nextPrompt: ' ', hasSuggestion: true, isReady: true, spaceAcceptActive: true }),
    'accept',
  );
  assert.equal(
    evaluatePromptTransition({ prevPrompt: 'a', nextPrompt: '', hasSuggestion: true, isReady: true, spaceAcceptActive: true }),
    'noop',
  );
  const older = {
    schemaVersion: 1 as const, agentId: 'a', turnId: 't1', primary: null, asyncDraft: null,
    activeSlot: 'primary' as const, asyncStatus: 'idle' as const, dismissedTurnId: null, updatedAt: 100,
  };
  const newer = { ...older, updatedAt: 200, asyncStatus: 'running' as const };
  assert.equal(mergeDraftStates(older, newer)?.updatedAt, 200);
  assert.equal(mergeDraftStates(newer, older)?.updatedAt, 200);
});

test('Paseo child agents skip prompt injection, auto prediction, and auto ensure while manual run still works', async t => {
  const p = pipeline(t);
  const openBase = {
    background: false,
    provider: 'pi',
    capabilities: { appendSystemPrompt: true },
    appendSystemPrompt: ['existing'],
  };
  // Delegated child agent skips system prompt injection; peer agent (e.g. ref-fork) still receives it.
  assert.equal(
    await p.invoke('agent.open.before', { request: { ...openBase, labels: { 'paseo.parent-agent-id': 'parent-1' } } }),
    undefined,
  );
  const peerOpen = await p.invoke('agent.open.before', {
    request: { ...openBase, labels: { 'paseo-ref-fork.forked': 'true' } },
  }) as { appendSystemPrompt?: string[] } | undefined;
  assert.equal(peerOpen?.appendSystemPrompt?.length, 2);

  // agent.turn.after skips immediately when parentAgentId is present on the hook payload.
  await p.invoke('agent.turn.after', {
    agent: { ...p.agent, parentAgentId: 'parent-1' },
    turnId: 't-child',
    outcome: { kind: 'completed' },
  });
  assert.equal(p.fetches.length, 0);
  assert.equal(p.created.length, 0);
  assert.equal(await p.get(), null);

  // Older daemon fallback: parentAgentId absent on hook payload, but timeline snapshot carries paseo.parent-agent-id.
  p.controls.labels = { 'paseo.parent-agent-id': 'parent-1' };
  await p.after('t-legacy-child');
  assert.equal(p.fetches.length, 1);
  assert.equal(p.created.length, 0);
  assert.equal(await p.get(), null);

  // Auto ensure skips child agents, while explicit manual /nd-predict still works on demand.
  assert.equal((await p.rpc(ensureSuggestionRpc)).state, null);
  assert.equal(p.created.length, 0);
  const manual = await p.rpc(runAsyncSuggestionRpc, { agentId: 'a', force: true });
  assert.equal(manual.started, true);
  assert.equal(manual.state?.asyncDraft?.text, 'Show the failure');
  assert.equal(p.created.length, 1);
});
