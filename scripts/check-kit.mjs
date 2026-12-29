import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import semver from 'semver';
import ts from 'typescript';

export function paseoPlugins() {
  const binary = process.env.PATH?.split(path.delimiter).map(dir => path.join(dir, 'paseo')).find(existsSync);
  const cli = binary ? path.resolve(realpathSync(binary), '../..')
    : path.join(execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim(), '@getpaseo/cli');
  if (!existsSync(cli)) return;
  return path.join(cli, 'node_modules/@getpaseo/server/dist/server/server/plugins');
}

const registrations = new Set(`addScreen addSettingsScreen addWorkspacePanel addAgentPanel addFilePanel
  addCommandCenterItem addSlashCommand addComposerItem addComposerPillItem addChatFooterItem addAction
  addKeybinding addCodeBlockRenderer addMarkdownMatcher addTheme addSidebarView addSidebarHeaderItem
  addSidebarFooterItem addWorkspaceRowBadgeItem addTimelineRenderer`.split(/\s+/));
const definitions = new Set(['defineRpc', 'defineSubscription', 'defineSettings', 'defineAttachmentSource', 'defineAgentTool']);
const moduleId = file => /^(?:shared|server|client)\/modules\/([^/]+)/.exec(file)?.[1];
const where = node => {
  const file = node.getSourceFile();
  return `${file.fileName}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
};
function walk(node, visit) {
  visit(node);
  ts.forEachChild(node, child => walk(child, visit));
}

export function audit(root) {
  const errors = [];
  const fail = (node, reason) => errors.push(`${where(node)}: ${reason}`);
  const manifest = JSON.parse(readFileSync(path.join(root, 'paseo-plugin.json'), 'utf8'));
  const minimum = manifest.requirements?.paseo && semver.minVersion(manifest.requirements.paseo);
  if (!minimum || (semver.gt(minimum, '0.18.0') && process.env.PASEO_ALLOW_NEWER_MIN !== '1')) {
    errors.push('paseo-plugin.json: minimum Paseo version must be <= 0.18.0');
  }
  const files = readdirSync(root).filter(name => /^index\..*\.tsx?$/.test(name));
  for (const dir of ['shared', 'client', 'server']) {
    if (!existsSync(path.join(root, dir))) continue;
    for (const file of readdirSync(path.join(root, dir), { recursive: true })) {
      if (/\.tsx?$/.test(file)) files.push(`${dir}/${file}`);
    }
  }
  // Bind local imports with TypeScript, without loading the SDK or the fixture's node_modules.
  const options = { noLib: true, types: [], jsx: ts.JsxEmit.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler };
  const host = ts.createCompilerHost(options);
  host.getCurrentDirectory = () => root;
  host.readFile = name => ts.sys.readFile(path.resolve(root, name));
  host.fileExists = name => ts.sys.fileExists(path.resolve(root, name));
  host.resolveModuleNames = (names, file) => names.map(name => name.startsWith('.')
    ? ts.resolveModuleName(name, path.resolve(root, file), options, host).resolvedModule : undefined);
  const program = ts.createProgram(files.sort(), options, host);
  const checker = program.getTypeChecker();
  function resolve(node, seen = new Set()) {
    if (!node || seen.has(node)) return;
    seen.add(node);
    if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isParenthesizedExpression(node)) {
      return resolve(node.expression, seen);
    }
    if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) return node;
    let symbol = checker.getSymbolAtLocation(node);
    if (symbol?.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const decl = symbol?.valueDeclaration;
    return decl?.initializer ? resolve(decl.initializer, seen) : node;
  }
  function value(node) {
    const literal = resolve(node);
    if (literal && (ts.isStringLiteralLike(literal) || ts.isNumericLiteral(literal))) return literal.text;
  }
  function fields(node) {
    const obj = resolve(node);
    if (!obj || !ts.isObjectLiteralExpression(obj)) return;
    const result = new Map();
    for (const prop of obj.properties) {
      if (ts.isSpreadAssignment(prop)) {
        for (const [key, val] of fields(prop.expression) ?? []) result.set(key, val);
      } else result.set(prop.name?.text, prop.initializer ?? prop.name);
    }
    return result;
  }
  const ids = new Map();
  const variants = new Set();
  function claim(kind, key, node) {
    const name = `${kind}:${key}`;
    const prior = ids.get(name);
    if (!prior) ids.set(name, node);
    else if (!(name === 'defineAgentTool:parent_memory' && variants.has(prior) && variants.has(node))) {
      fail(node, `duplicate ${name} (first at ${where(prior)})`);
    }
  }
  const catalogs = new Map();
  const scope = file => moduleId(file) ?? 'host';
  const placeholders = text => [...new Set([...text.matchAll(/{{\s*([\w.]+)\s*}}/g)].map(m => m[1]))].sort();
  function translations(call, file) {
    const locales = fields(fields(call.arguments[0])?.get('resources'));
    const english = fields(locales?.get('en'));
    if (!english?.size) return fail(call, 'missing non-empty en resources');
    for (const [locale, resource] of locales) {
      let canonical;
      try { canonical = Intl.getCanonicalLocales(locale)[0]; } catch { /* invalid locale */ }
      if (!canonical || locale !== canonical) fail(resource, `non-canonical locale ${locale}`);
      const messages = fields(resource) ?? new Map();
      for (const key of new Set([...english.keys(), ...messages.keys()])) {
        const en = value(english.get(key));
        const text = value(messages.get(key));
        if (!en?.trim() || !text?.trim() || String(placeholders(en)) !== String(placeholders(text))) {
          fail(resource, `translation key or placeholder mismatch: ${locale}.${key}`);
        }
      }
    }
    const group = catalogs.get(scope(file)) ?? new Map();
    group.set(call, english);
    catalogs.set(scope(file), group);
  }
  const calls = [];
  const coverage = new Map();
  for (const file of files) {
    const source = program.getSourceFile(file);
    const client = file.startsWith('client/') || file === 'index.client.tsx';
    const native = client && !/^client\/(?:modules\/[^/]+\/)?web\.ts$/.test(file);
    walk(source, node => {
      const spec = node.moduleSpecifier ?? (ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.text === 'require')
        ? node.arguments[0] : ts.isImportTypeNode(node) ? node.argument.literal : undefined);
      if (spec && ts.isStringLiteralLike(spec)) {
        const name = spec.text;
        if (client && (/^node:/.test(name) || /(^|\/)server(\/|$)/.test(name))) fail(spec, `client import ${name}`);
        const target = moduleId(name.startsWith('.') ? path.join(path.dirname(file), name) : name);
        if (moduleId(file) && target && target !== moduleId(file)) fail(spec, `cross-module import ${name}`);
      }
      if (native) {
        if ((ts.isForOfStatement(node) || ts.isForInStatement(node) || ts.isForStatement(node)) &&
            node.statement) {
          let hasClosure = false;
          const scanBody = (child) => {
            if (hasClosure) return;
            if (ts.isArrowFunction(child) || ts.isFunctionExpression(child)) {
              hasClosure = true;
              return;
            }
            ts.forEachChild(child, scanBody);
          };
          scanBody(node.statement);
          if (hasClosure) fail(node, 'Hermes-unsafe closure inside for loop (use .forEach)');
        }
        if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
            ts.isIdentifier(node.tagName) && /^[a-z]/.test(node.tagName.text)) fail(node, 'HTML JSX');
        if (ts.isJsxAttribute(node) && ['className', 'onClick'].includes(node.name.text)) fail(node, 'DOM attribute');
        if (ts.isIdentifier(node) && ['document', 'window', 'navigator', 'localStorage'].includes(node.text)) {
          const property = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;
          if (property ? node.parent.expression.text === 'globalThis' : !checker.getSymbolAtLocation(node)?.valueDeclaration) {
            fail(node, `DOM global ${node.text}`);
          }
        }
      }
      // Ref Fork exposes exactly one of two schemas, selected by lineage depth.
      if (file === 'server/modules/ref-fork/tools.ts' && ts.isConditionalExpression(node) &&
          ts.isArrayLiteralExpression(node.parent) && node.parent.elements.length === 1 &&
          ts.isReturnStatement(node.parent.parent) && node.parent.parent.parent.parent.name?.text === 'getParentMemoryTools' &&
          node.whenTrue.text === 'multiAncestorTool' &&
          node.whenFalse.text === 'singleAncestorTool') {
        variants.add(resolve(node.whenTrue));
        variants.add(resolve(node.whenFalse));
      }
      if (ts.isCallExpression(node)) {
        const name = node.expression.name?.text ?? node.expression.text;
        calls.push({ node, name, file });
        if (name === 'defineTranslations') translations(node, file);
      }
      if (file === 'server/host/registry.ts' && ts.isVariableDeclaration(node) && node.name.text === 'SERVER_MODULES') {
        for (const entry of resolve(node.initializer)?.elements ?? []) {
          const object = fields(entry);
          const meta = resolve(object.get('meta'));
          const id = value(meta.arguments?.[0] ?? fields(meta)?.get('id'));
          const contracts = new Map();
          for (const [kind, array] of fields(object.get('predeclaredContracts')) ?? []) {
            for (const item of resolve(array)?.elements ?? []) contracts.set(resolve(item), kind);
          }
          coverage.set(id, contracts);
        }
      }
    });
  }
  for (const { node, name, file } of calls) {
    const [arg, params] = node.arguments;
    if (definitions.has(name) || registrations.has(name)) {
      const props = fields(arg);
      const field = ['defineRpc', 'defineSubscription', 'defineAgentTool', 'addSlashCommand'].includes(name) ? 'name' : 'id';
      let key = value(props?.get(field));
      if (name === 'addTimelineRenderer') {
        const kind = value(props?.get('kind')), version = value(props?.get('version'));
        if (kind && version) key = `${kind}/${version}`;
      }
      if (!key) {
        if (definitions.has(name) || file !== 'client/host/runtime.tsx' || props?.has(field)) fail(node, `unresolved ${name} ID`);
        continue;
      }
      claim(['defineRpc', 'defineSubscription'].includes(name) ? 'method' : name, key, node);
      if (name === 'defineSettings') {
        for (const op of ['read', 'write', 'reset']) claim('method', `settings.${key}.${op}`, node);
      }
    }
    if (file.startsWith('server/modules/') && ['handle', 'registerSettings'].includes(name) && node.expression.expression?.text === 'server') {
      const contract = resolve(arg);
      const kind = name === 'registerSettings' ? 'settings' : contract?.expression?.text === 'defineSubscription' ? 'subscriptions' : 'rpcs';
      if (coverage.get(moduleId(file))?.get(contract) !== kind) fail(node, `missing predeclaredContracts.${kind}: ${arg.getText()}`);
    }
    if (name !== 't' && name !== 'message') continue;
    const group = catalogs.get(scope(file));
    const key = value(arg);
    if (!group || key === undefined) continue;
    const declaration = checker.getSymbolAtLocation(node.expression)?.valueDeclaration;
    const receiver = resolve(node.expression.expression ?? (declaration && ts.isBindingElement(declaration)
      ? declaration.parent.parent.initializer : undefined));
    const source = receiver?.expression?.text === 'useTranslation' ? resolve(receiver.arguments[0]) : receiver;
    const catalog = group.get(source) ?? (group.size === 1 ? group.values().next().value : undefined);
    if (!catalog) {
      fail(node, `ambiguous translation catalog for ${key}`);
      continue;
    }
    const text = value(catalog.get(key));
    if (!text) fail(node, `unknown translation ${key}`);
    else {
      const supplied = params ? fields(params) : new Map();
      if (supplied && String([...supplied.keys()].sort()) !== String(placeholders(text))) fail(node, `translation params: ${key}`);
    }
  }
  return errors;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const full = !process.argv.includes('--collisions-only');
  if (full) for (const cmd of ['typecheck', 'test', 'check:vendor']) execFileSync('npm', ['run', cmd], { stdio: 'inherit' });
  const errors = audit(process.cwd());
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('Manifest, boundaries, translations, collisions and contract coverage passed');
    if (full) {
      const plugins = paseoPlugins();
      if (plugins) {
        const { compileDirectoryPlugin } = await import(path.join(plugins, 'compiler-build.js'));
        await compileDirectoryPlugin(process.cwd(), '0.23.0');
        console.log('Paseo compiler smoke passed');
      } else console.log('Paseo CLI not installed; compiler smoke skipped');
    }
  }
}
