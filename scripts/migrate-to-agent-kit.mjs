import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const modules = ['agent-policies', 'ref-fork', 'next-draft', 'exporter'];
const kit = 'paseo-agent-kit';

export function runMigration({ paseoHome, dryRun = false, rollback = false, force = false }) {
  const root = join(paseoHome, 'plugin-settings');
  const actions = [];
  function write(target, bytes) {
    actions.push(`${dryRun ? 'Would write' : 'Write'} ${target}`);
    if (dryRun) return;
    mkdirSync(dirname(target), { recursive: true });
    const temp = `${target}.${randomUUID()}.tmp`;
    writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 });
    renameSync(temp, target);
  }
  for (const id of modules) {
    const name = `${id === 'exporter' ? 'export-defaults' : id}.json`;
    const legacy = join(root, `paseo-${id}`, name);
    const bundled = join(root, kit, name);
    const [source, target] = rollback ? [bundled, legacy] : [legacy, bundled];
    if (!existsSync(source)) continue;
    const bytes = readFileSync(source);
    if (existsSync(target)) {
      const old = readFileSync(target);
      if (old.equals(bytes) || (!rollback && !force)) continue;
      if (rollback) {
        let backup = `${target}.pre-rollback.bak`;
        for (let n = 1; existsSync(backup); n++) backup = `${target}.pre-rollback.bak.${n}`;
        write(backup, old);
      }
    }
    write(target, bytes);
  }
  const host = join(root, kit, 'kit-host.json');
  if (!rollback && !existsSync(host)) {
    const enabledModules = Object.fromEntries(modules.map(id => [id, true]));
    write(host, JSON.stringify({ version: 1, values: { enabledModules, policiesErrorPolicy: 'fail-open' } }, null, 2) + '\n');
  }
  const directory = fileURLToPath(new URL('../', import.meta.url)).replaceAll("'", "'\\''");
  const commands = rollback
    ? [`paseo plugin disable ${kit}`, ...modules.map(id => `paseo plugin enable paseo-${id}`)]
    : [...modules.map(id => `paseo plugin disable paseo-${id}`), `paseo plugin add '${directory}'`];
  return { actions, commands };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: {
    'paseo-home': { type: 'string' }, 'dry-run': { type: 'boolean' },
    rollback: { type: 'boolean' }, force: { type: 'boolean' },
  } });
  const { actions, commands } = runMigration({
    paseoHome: values['paseo-home'] || process.env.PASEO_HOME?.trim() || join(homedir(), '.paseo'),
    dryRun: values['dry-run'], rollback: values.rollback, force: values.force,
  });
  console.log([...actions, 'Next steps:', ...commands].join('\n'));
}
