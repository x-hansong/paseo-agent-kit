#!/usr/bin/env node
/**
 * Deterministic copy-and-rewrite sync from `vendor/<mod>/` into the physical
 * Paseo runtime layers:
 *   - `shared/modules/<mod>/`
 *   - `server/modules/<mod>/` (+ `entry.ts` from `index.server.ts`)
 *   - `client/modules/<mod>/` (+ `entry.tsx` from `index.client.tsx`)
 *
 * Usage:
 *   node scripts/sync-vendor.mjs          # sync all vendored modules
 *   node scripts/sync-vendor.mjs --check  # verify synced files match vendor/ exactly
 */

import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MANIFEST_PATH = path.join(REPO_ROOT, "vendor", "manifest.json");
const CHECK_MODE = process.argv.includes("--check");

const GENERATED_HEADER = "// Synced from vendor/ by scripts/sync-vendor.mjs. Do not edit directly.\n";

function isSourceFile(name) {
  return /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|svg|json)$/.test(name) && !/\.test\.[cm]?[jt]sx?$/.test(name);
}

/**
 * Rewrite relative imports when moving a standard Paseo plugin into
 * `{client,server,shared}/modules/<modId>/`.
 */
export function rewriteModuleImports(content, { modId, layer, depthFromModRoot, isEntry }) {
  const upToLayers = "../".repeat(depthFromModRoot + 3);
  let out = content;

  if (isEntry) {
    // Entry file moves from `<root>/index.{server,client}.ts(x)` into `<layer>/modules/<modId>/entry.ts(x)`.
    out = out.replace(
      /(from\s+["']|import\s*\(\s*["'])\.\/shared\/([^"']+)(["'])/g,
      `$1${upToLayers}shared/modules/${modId}/$2$3`,
    );
    out = out.replace(
      new RegExp(`(from\\s+["']|import\\s*\\(\\s*["'])\\.\\/${layer}\\/([^"']+)(["'])`, "g"),
      "$1./$2$3",
    );
  } else if (layer === "server" || layer === "client") {
    // Files inside `<layer>/` move into `<layer>/modules/<modId>/`.
    const relPrefix = "../".repeat(depthFromModRoot + 1);
    const escapedPrefix = relPrefix.replaceAll(".", "\\.");
    out = out.replace(
      new RegExp(`(from\\s+["']|import\\s*\\(\\s*["'])${escapedPrefix}shared\\/([^"']+)(["'])`, "g"),
      `$1${upToLayers}shared/modules/${modId}/$2$3`,
    );
  }

  return `${GENERATED_HEADER}${out}`;
}

async function collectFiles(dir, base = dir) {
  const results = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err && err.code === "ENOENT") return results;
    throw err;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await collectFiles(full, base)));
    } else if (entry.isFile() && isSourceFile(entry.name)) {
      results.push(path.relative(base, full));
    }
  }
  return results.sort();
}

async function buildExpectedFiles(mod) {
  const vendorRoot = path.join(REPO_ROOT, mod.vendorDir);
  /** @type {Map<string, string>} */
  const expected = new Map();

  for (const layer of ["shared", "server", "client"]) {
    const srcLayer = path.join(vendorRoot, layer);
    const relFiles = await collectFiles(srcLayer);
    for (const rel of relFiles) {
      const raw = await readFile(path.join(srcLayer, rel), "utf8");
      const depth = rel.split(path.sep).length - 1;
      const transformed = rewriteModuleImports(raw, {
        modId: mod.id,
        layer,
        depthFromModRoot: depth,
        isEntry: false,
      });
      expected.set(path.join(layer, "modules", mod.id, rel), transformed);
    }
  }

  if (mod.entryServer) {
    const raw = await readFile(path.join(vendorRoot, mod.entryServer), "utf8");
    const ext = path.extname(mod.entryServer);
    const transformed = rewriteModuleImports(raw, {
      modId: mod.id,
      layer: "server",
      depthFromModRoot: 0,
      isEntry: true,
    });
    expected.set(path.join("server", "modules", mod.id, `entry${ext}`), transformed);
  }

  if (mod.entryClient) {
    const raw = await readFile(path.join(vendorRoot, mod.entryClient), "utf8");
    const ext = path.extname(mod.entryClient);
    const transformed = rewriteModuleImports(raw, {
      modId: mod.id,
      layer: "client",
      depthFromModRoot: 0,
      isEntry: true,
    });
    expected.set(path.join("client", "modules", mod.id, `entry${ext}`), transformed);
  }

  for (const patch of mod.replacements ?? []) {
    const current = expected.get(patch.file);
    if (current === undefined) {
      throw new Error(`Vendor replacement target file not found in synced output: ${patch.file}`);
    }
    if (!current.includes(patch.target)) {
      throw new Error(`Vendor replacement target string not found in ${patch.file}`);
    }
    expected.set(patch.file, current.replace(patch.target, patch.replacement));
  }

  return expected;
}

async function main() {
  const manifest = JSON.parse(await readFile(MANIFEST_PATH, "utf8"));
  const drifts = [];
  let totalWritten = 0;

  for (const mod of manifest.modules ?? []) {
    const expected = await buildExpectedFiles(mod);
    const managedDirs = ["shared", "server", "client"].map((layer) =>
      path.join(REPO_ROOT, layer, "modules", mod.id),
    );

    if (CHECK_MODE) {
      const actualSet = new Set();
      for (const dir of managedDirs) {
        for (const rel of await collectFiles(dir, REPO_ROOT)) {
          actualSet.add(rel);
        }
      }
      for (const [rel, content] of expected) {
        const full = path.join(REPO_ROOT, rel);
        const actual = await readFile(full, "utf8").catch(() => null);
        if (actual !== content) {
          drifts.push(`drift: ${rel}`);
        }
        actualSet.delete(rel);
      }
      for (const extra of actualSet) {
        drifts.push(`extra synced file not in vendor/: ${extra}`);
      }
    } else {
      for (const dir of managedDirs) {
        await rm(dir, { recursive: true, force: true });
      }
      for (const [rel, content] of expected) {
        const full = path.join(REPO_ROOT, rel);
        await mkdir(path.dirname(full), { recursive: true });
        await writeFile(full, content, "utf8");
        totalWritten += 1;
      }
      console.log(`Synced vendor module "${mod.id}": ${expected.size} file(s).`);
    }
  }

  if (CHECK_MODE) {
    if (drifts.length > 0) {
      console.error("Vendor sync check failed:");
      for (const d of drifts) console.error(`  - ${d}`);
      console.error("Run `npm run sync:vendor` to reconcile.");
      process.exit(1);
    }
    console.log("Vendor sync check passed.");
  } else {
    console.log(`Done. Wrote ${totalWritten} file(s).`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
