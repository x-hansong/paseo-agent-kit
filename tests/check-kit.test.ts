import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

const { audit } = await import(new URL('../scripts/check-kit.mjs', import.meta.url).href);

test('static gates accept the full kit', () => assert.deepEqual(audit(process.cwd()), []));

test('audit reports both claimants, resolves imported constants and rejects boundary violations', t => {
  const root = mkdtempSync(join(tmpdir(), 'kit-gate-'));
  t.after(() => rmSync(root, { recursive: true }));
  function put(name: string, contents: string) {
    const dest = join(root, name);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, contents);
  }
  put('paseo-plugin.json', JSON.stringify({ requirements: { paseo: '>=0.18.0' } }));
  put('shared/ids.ts', `export const ID = 'collision' as const;`);
  put('client/modules/a/file.tsx', `import { ID } from '../../../shared/ids';
    import '../b/file'; import 'node:fs'; import '../../../server/hidden';
    const cmd = 'run'; client.addSlashCommand({name:cmd});
    defineRpc({name: ID}); defineSettings({id:'foo'});
    client.addTimelineRenderer({kind:ID, version:1});
    const html = <div onClick={() => window.close()}/>;
    for (const m of ['a', 'b']) { const f = () => m; void f; }
    const msgs = defineTranslations({resources:{en:{ok:'{{n}}'},'zh-cn':{ok:'oops'}}});
    msgs.message('ok'); t('other');`);
  put('client/modules/b/file.ts', `defineSubscription({name:'settings.foo.write'});
    defineRpc({ name:'collision' }); defineSettings({id:'foo'});
    client.addSlashCommand({ name:'run' }); client.addTimelineRenderer({kind:'collision', version:1});
    const b = defineTranslations({resources:{en:{other:'yes'}}}); b.message('other');`);
  put('server/modules/a/entry.ts', `server.handle(missing, () => {});`);
  put('client/modules/c/i18n.ts', `
    const first = defineTranslations({resources:{en:{one:'{{value}}'}}});
    const second = defineTranslations({resources:{en:{two:'ok'}}});
    const { t } = useTranslation(first);
    t('one', {value: 1}); second.message('two');
    t('two'); second.message('one');`);
  const errors: string[] = audit(root);
  for (const reason of ['duplicate method:collision', 'duplicate defineSettings:foo', 'duplicate addSlashCommand:run',
    'duplicate method:settings.foo.write', 'duplicate addTimelineRenderer:collision/1', 'cross-module import',
    'client import node:fs', 'client import ../../../server', 'HTML JSX', 'DOM attribute', 'DOM global window',
    'Hermes-unsafe closure inside for loop',
    'missing predeclaredContracts', 'translation params', 'unknown translation other', 'non-canonical locale', 'placeholder mismatch']) {
    assert(errors.some(e => e.includes(reason)), `${reason}\n${errors.join('\n')}`);
  }
  assert.match(errors.find(e => e.includes('duplicate method:collision'))!, /b\/file.ts:2.*a\/file.tsx:4/);
  assert(!errors.some(e => e.includes('b/file.ts:4')));
  assert.equal(errors.filter(e => e.includes('c/i18n.ts:6: unknown translation')).length, 2);
  assert(!errors.some(e => e.includes('c/i18n.ts:5')));
});
