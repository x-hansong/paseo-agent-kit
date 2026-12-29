# paseo-agent-kit

Modular host plugin for Paseo bundling five agent productivity modules behind scoped runtime isolation, hot toggles, and static contract gates:

- **Agent Policies** (`agent-policies`): Conditional `agent.open.before` behavioral policy injection, server-side Profile expansion, local per-host overrides, and `/policies` mid-session attachments.
- **Reference Fork** (`ref-fork`): Cross-model conversation turn forking (`/rfork`, per-turn action bar, `file-only` or lazy `parent_memory` tool mode).
- **Next Draft** (`next-draft`): Two-stage predictive next-message completion combining zero-overhead inline tags, local numbered-choice fallback, async Paseo Profile prediction (default `Sol`), persistent dual-slot metadata storage, side-by-side comparison UI, `/nd-predict [profile]`, desktop `Tab`, and mobile `Space` accept.
- **Conversation Exporter** (`exporter`, vendored from `sgoley/paseo-exporter`): Export conversations as Markdown or JSON to clipboard or host folders (`/export` and composer pill).
- **Prompt Manager** (`prompt-manager`, vendored from `yannelli/paseo-prompt-manager`): Markdown prompt library with template variables, version history, imports, optional Git sync, `/prompts`, `/prompt <id>`, composer pill, and attachment source (reads `~/.config/paseo/prompt-manager.json` directly with zero migration).

## Architecture

- **Physical layering**: `shared/modules/<mod>/`, `server/modules/<mod>/`, and `client/modules/<mod>/` satisfy Paseo `compiler-build.js` cross-runtime boundary checks natively.
- **Scoped server & client proxies**: Per-module `dataDir` isolation, `ModuleErrorBoundary` UI containment, automatic remover tracking, priority-ordered `agent.open.before` (`100 -> 200 -> 300`) with configurable `fail-open` / `fail-closed` for `agent-policies`, and `predeclaredContracts` pre-registration for live hot toggles without daemon restarts.
- **Upstream vendor tracking**: Third-party snapshots live unimported in `vendor/<mod>/` and sync deterministically via `npm run sync:vendor` (`vendor/manifest.json`).
- **Fleet compatibility**: Manifest keeps `requirements.paseo: ">=0.18.0"`, preserving optional API absence on older clients so capability checks degrade cleanly.

## Commands

```bash
npm run typecheck          # TypeScript strict check
npm test                   # Unit tests + real Paseo PluginRuntime integration test
npm run sync:vendor        # Sync vendored third-party modules into runtime layers
npm run check:vendor       # Verify synced files match vendor/
npm run check:collisions   # AST collision, cross-module isolation, i18n, and DOM gates
npm run check              # Full verification + real Paseo compiler smoke check
```

## Lossless migration & rollback

Preview and copy existing settings envelopes from the legacy plugins into `~/.paseo/plugin-settings/paseo-agent-kit/` without deleting originals:

```bash
node scripts/migrate-to-agent-kit.mjs --dry-run
node scripts/migrate-to-agent-kit.mjs
```

To roll back to the standalone plugins:

```bash
node scripts/migrate-to-agent-kit.mjs --rollback
```

> Note: Historical `ref-fork-turn-bar` and `ref-fork-lineage` timeline rows written by standalone `paseo-ref-fork` carry `pluginId: "paseo-ref-fork"` and stop rendering after the legacy plugin is removed. New turns render under `paseo-agent-kit`, and all existing `/rfork` flows, lineage metadata, and snapshot files remain compatible.
