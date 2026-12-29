import { useSyncExternalStore } from "react";
import { getActiveCandidate, type DraftCandidate, type NextDraftAgentState } from "../../../shared/modules/next-draft/contracts.ts";
import {
  DEFAULT_NEXT_DRAFT_SETTINGS,
  type NextDraftSettings,
} from "../../../shared/modules/next-draft/settings.ts";

type Listener = () => void;
type SuggestionRecord = DraftCandidate & { agentId: string };

// The single-slot UI uses its record id as the dismissal key, now scoped to a turn.
function activeRecord(state: NextDraftAgentState): SuggestionRecord | null {
  const draft = getActiveCandidate(state);
  return draft && { ...draft, id: state.turnId, agentId: state.agentId };
}

export class SuggestionClientStore {
  private readonly records = new Map<string, SuggestionRecord>();
  private readonly dismissedIds = new Map<string, string>();
  private readonly inlineAgents = new Set<string>();
  private readonly agentIdle = new Map<string, boolean>();
  private readonly listeners = new Set<Listener>();
  private settings: NextDraftSettings = DEFAULT_NEXT_DRAFT_SETTINGS;
  private version = 0;

  private emit(): void {
    this.version += 1;
    for (const listener of this.listeners) {
      listener();
    }
  }

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getVersion = (): number => this.version;

  applySnapshot(list: readonly NextDraftAgentState[]): void {
    this.records.clear();
    for (const state of list) {
      const rec = activeRecord(state);
      if (rec) this.records.set(rec.agentId, rec);
    }
    this.emit();
  }

  upsert(state: NextDraftAgentState): void {
    const record = activeRecord(state);
    if (!record) return this.clear(state.agentId);
    this.records.set(record.agentId, record);
    if (this.dismissedIds.get(record.agentId) !== record.id) {
      this.dismissedIds.delete(record.agentId);
    }
    this.emit();
  }

  clear(agentId: string): void {
    const hadRecord = this.records.delete(agentId);
    const hadDismiss = this.dismissedIds.delete(agentId);
    const hadInline = this.inlineAgents.delete(agentId);
    if (hadRecord || hadDismiss || hadInline) {
      this.emit();
    }
  }

  markLocalDismissed(agentId: string, suggestionId: string): void {
    if (this.dismissedIds.get(agentId) === suggestionId) return;
    this.dismissedIds.set(agentId, suggestionId);
    this.emit();
  }

  setInlineAgents(nextIds: ReadonlySet<string>): void {
    let changed = nextIds.size !== this.inlineAgents.size;
    if (!changed) {
      for (const id of nextIds) {
        if (!this.inlineAgents.has(id)) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return;
    this.inlineAgents.clear();
    for (const id of nextIds) {
      this.inlineAgents.add(id);
    }
    this.emit();
  }

  getActive(agentId: string): SuggestionRecord | null {
    const rec = this.records.get(agentId);
    if (!rec) return null;
    if (this.dismissedIds.get(agentId) === rec.id) return null;
    return rec;
  }

  getAllActive(): SuggestionRecord[] {
    const result: SuggestionRecord[] = [];
    for (const [agentId, rec] of this.records) {
      if (this.dismissedIds.get(agentId) !== rec.id) {
        result.push(rec);
      }
    }
    return result;
  }

  isInlineCovered(agentId: string): boolean {
    return this.inlineAgents.has(agentId);
  }

  setSettings(next: NextDraftSettings): void {
    this.settings = next;
  }

  getSettings(): NextDraftSettings {
    return this.settings;
  }

  setAgentIdle(agentId: string, isIdle: boolean): void {
    this.agentIdle.set(agentId, isIdle);
  }

  isAgentIdle(agentId: string): boolean {
    return this.agentIdle.get(agentId) ?? true;
  }

  reset(): void {
    this.records.clear();
    this.dismissedIds.clear();
    this.inlineAgents.clear();
    this.agentIdle.clear();
    this.emit();
  }
}

export function useActiveSuggestion(
  store: SuggestionClientStore,
  agentId: string,
): SuggestionRecord | null {
  return useSyncExternalStore(
    store.subscribe,
    () => store.getActive(agentId),
    () => store.getActive(agentId),
  );
}

export function useIsInlineCovered(
  store: SuggestionClientStore,
  agentId: string,
): boolean {
  return useSyncExternalStore(
    store.subscribe,
    () => store.isInlineCovered(agentId),
    () => store.isInlineCovered(agentId),
  );
}
