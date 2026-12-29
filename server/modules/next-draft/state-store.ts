import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SubscriptionEvent } from "@getpaseo/plugin";
import type { PluginHookContext } from "@getpaseo/plugin/server";
import {
  NEXT_DRAFT_METADATA_KEY, nextDraftAgentStateSchema,
  type NextDraftAgentState, type suggestionsSubscription,
} from "../../../shared/modules/next-draft/contracts.ts";

type Paseo = PluginHookContext["paseo"];
type Change = Exclude<SubscriptionEvent<typeof suggestionsSubscription>, { type: "snapshot" }>;
type Listener = (event: Change) => void;

function restore(value: unknown): NextDraftAgentState | null {
  const state = nextDraftAgentStateSchema.safeParse(value).data;
  if (!state) return null;
  if (state.asyncStatus === "running") state.asyncStatus = "idle";
  return state;
}

export class StateStore {
  private readonly records = new Map<string, NextDraftAgentState>();
  private readonly listeners = new Set<Listener>();
  private readonly reads = new Map<string, Promise<NextDraftAgentState | null>>();
  private readonly writes = new Map<string, Promise<void>>();
  private readonly file: string;
  private timer?: NodeJS.Timeout;
  private saving = Promise.resolve();

  constructor(private readonly dataDir: string) {
    this.file = join(dataDir, "states.json");
    try {
      const entries: unknown = JSON.parse(readFileSync(this.file, "utf8"));
      if (!Array.isArray(entries)) return;
      for (const entry of entries) {
        const state = restore(entry);
        if (state) this.cache(state);
      }
    } catch {
      // Missing or invalid caches can be rebuilt from metadata or the timeline.
    }
  }

  get(agentId: string): NextDraftAgentState | null {
    const state = this.records.get(agentId);
    if (state) this.cache(state);
    return state ?? null;
  }

  list(): NextDraftAgentState[] {
    return [...this.records.values()];
  }

  private cache(state: NextDraftAgentState) {
    this.records.delete(state.agentId);
    this.records.set(state.agentId, state);
    if (this.records.size > 500) {
      const oldest = this.records.keys().next();
      if (!oldest.done) {
        this.records.delete(oldest.value);
        this.emit({ type: "clear", agentId: oldest.value });
      }
    }
  }

  async readPersistedOrMetadata(agentId: string, paseo?: Paseo): Promise<NextDraftAgentState | null> {
    const cached = this.get(agentId);
    if (cached || !paseo || this.writes.has(agentId)) return cached;
    const pending = this.reads.get(agentId);
    if (pending) return pending;
    const read = this.readMetadata(agentId, paseo).then(state => {
      // A clear or upsert while refresh was pending wins over the old snapshot.
      if (this.reads.get(agentId) !== read) return this.get(agentId);
      this.reads.delete(agentId);
      if (state?.agentId !== agentId) return null;
      this.cache(state);
      this.scheduleSave();
      return state;
    });
    this.reads.set(agentId, read);
    return read;
  }

  private async readMetadata(agentId: string, paseo: Paseo) {
    try {
      const handle = paseo.agents.ref(agentId);
      const result = await handle.refresh();
      return restore((result?.agent?.metadata ?? handle.metadata)?.[NEXT_DRAFT_METADATA_KEY]);
    } catch {
      return null;
    }
  }

  private async syncMetadata(agentId: string, state: NextDraftAgentState | null, paseo?: Paseo) {
    if (!paseo) return;
    const previous = this.writes.get(agentId) ?? Promise.resolve();
    const write = previous.then(async () => {
      await paseo.agents.ref(agentId).setMetadata({ [NEXT_DRAFT_METADATA_KEY]: state });
    }).catch(() => { /* Hosts without entityMetadata use the stream and disk. */ });
    this.writes.set(agentId, write);
    await write;
    if (this.writes.get(agentId) === write) this.writes.delete(agentId);
  }

  upsert(state: NextDraftAgentState, paseo?: Paseo) {
    this.reads.delete(state.agentId);
    this.cache(state);
    this.emit({ type: "upsert", state });
    this.scheduleSave();
    return this.syncMetadata(state.agentId, state, paseo);
  }

  clear(agentId: string, paseo?: Paseo) {
    this.reads.delete(agentId);
    this.records.delete(agentId);
    this.emit({ type: "clear", agentId });
    this.scheduleSave();
    return this.syncMetadata(agentId, null, paseo);
  }

  async dismiss(agentId: string, expectedTurnId?: string, paseo?: Paseo): Promise<boolean> {
    await this.readPersistedOrMetadata(agentId, paseo);
    const state = this.get(agentId);
    if (!state || (expectedTurnId !== undefined && state.turnId !== expectedTurnId)) return false;
    await this.upsert({ ...state, dismissedTurnId: state.turnId, updatedAt: Date.now() }, paseo);
    return true;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit(event: Change) {
    for (const listener of this.listeners) listener(event);
  }

  private scheduleSave() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.flush(); }, 100);
  }

  flush() {
    if (!this.timer) return this.saving;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.saving = this.saving.then(async () => {
      await mkdir(this.dataDir, { recursive: true });
      const temp = `${this.file}.tmp`;
      await writeFile(temp, JSON.stringify(this.list()), { mode: 0o600 });
      await rename(temp, this.file);
    }).catch(error => console.error("[next-draft] state save failed", error));
    return this.saving;
  }

  async dispose() {
    this.reads.clear();
    this.listeners.clear();
    await Promise.all([this.flush(), ...this.writes.values()]);
  }
}
