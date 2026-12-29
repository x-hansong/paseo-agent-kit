import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { kitHostSettingsSchema } from '../shared/host/contracts.ts';

const { runMigration } = await import(new URL('../scripts/migrate-to-agent-kit.mjs', import.meta.url).href);

test('migration preserves envelopes, respects dry-run and force, and backs up rollback', t => {
  const paseoHome = mkdtempSync(join(tmpdir(), 'kit-migration-'));
  t.after(() => rmSync(paseoHome, { recursive: true }));
  const root = join(paseoHome, 'plugin-settings');
  const kit = join(root, 'paseo-agent-kit');
  const ids = ['agent-policies', 'ref-fork', 'next-draft', 'exporter'];
  const original = '{ "version": 1, "values": {} }\n';
  const changed = '{"version":2,"values":{"key":"修改"}}';
  for (const id of ids) {
    const dir = join(root, `paseo-${id}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${id === 'exporter' ? 'export-defaults' : id}.json`), original);
  }
  runMigration({ paseoHome, dryRun: true });
  assert(!existsSync(kit));
  runMigration({ paseoHome });
  const host = join(kit, 'kit-host.json');
  const envelope = JSON.parse(readFileSync(host, 'utf8'));
  assert.equal(envelope.version, 1);
  assert.deepEqual(kitHostSettingsSchema.parse(envelope.values), {
    enabledModules: Object.fromEntries(ids.map(id => [id, true])), policiesErrorPolicy: 'fail-open',
  });
  for (const id of ['agent-policies', 'ref-fork', 'next-draft', 'export-defaults']) {
    assert.equal(readFileSync(join(kit, `${id}.json`), 'utf8'), original);
  }
  const target = join(kit, 'export-defaults.json');
  const legacy = join(root, 'paseo-exporter', 'export-defaults.json');
  writeFileSync(target, changed);
  assert.deepEqual(runMigration({ paseoHome }).actions, []);
  assert.equal(readFileSync(target, 'utf8'), changed);
  runMigration({ paseoHome, force: true });
  assert.equal(readFileSync(target, 'utf8'), original);
  writeFileSync(target, changed);
  runMigration({ paseoHome, rollback: true, dryRun: true });
  assert.equal(readFileSync(legacy, 'utf8'), original);
  runMigration({ paseoHome, rollback: true });
  assert.equal(readFileSync(legacy, 'utf8'), changed);
  assert.equal(readFileSync(`${legacy}.pre-rollback.bak`, 'utf8'), original);
  assert.deepEqual(runMigration({ paseoHome, rollback: true }).actions, []);
});
