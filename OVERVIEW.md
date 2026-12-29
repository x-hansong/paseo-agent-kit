# Agent Kit

Modular Paseo host plugin that combines five agent workflow modules with per-module fault isolation and live hot toggles:

- **Agent Policies**: Rule-based behavioral prompt injection on session open, Profile-bound delegation templates, host-local overrides, and `/policies` mid-session attachments.
- **Reference Fork**: Cross-model conversation turn forking (`/rfork`) with per-turn quick actions and lazy parent-history snapshots.
- **Next Draft**: Two-stage predictive next-message drafts with zero-overhead inline tags, local numbered-choice fallback, optional async Paseo Profile fallback (default `Sol`), persistent dual-slot metadata cards that stay visible across `closed` sessions and restarts, side-by-side comparison (`/nd-predict [profile]`), desktop `Tab`, and mobile `Space` acceptance.
- **Conversation Exporter**: Export agent conversations as Markdown or JSON to your clipboard or a host directory (`/export`).
- **Prompt Manager**: Markdown prompt library with template variables, version history, imports, optional Git sync, `/prompts`, `/prompt`, composer picker, and attachment source.

## Settings and hot toggles

Open **Settings -> Plugins -> Agent Kit** to manage modules from the **Overview** tab:

- Toggle individual modules on or off at runtime without restarting the daemon.
- Inspect per-module health status and recent startup or session-open errors.
- Configure whether Agent Policies failures during session open default to `fail-open` (continue opening) or `fail-closed` (abort opening).
- Switch to each enabled module's native settings tab right beside **Overview**.
