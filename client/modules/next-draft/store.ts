import { useSyncExternalStore } from "react";
import {
  getActiveCandidate,
  nextDraftAgentStateSchema,
  type DraftCandidate,
  type NextDraftAgentState,
} from "../../../shared/modules/next-draft/contracts.ts";
import {
  DEFAULT_NEXT_DRAFT_SETTINGS,
  type NextDraftSettings,
} from "../../../shared/modules/next-draft/settings.ts";

type Listener = () => void;

export function parseMetadataDraftState(raw: unknown): NextDraftAgentState | null {
  if (!raw || typeof raw !== "object") return null;
  const parsed = nextDraftAgentStateSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function mergeDraftStates(
  metaState: NextDraftAgentState | null,
  streamState: NextDraftAgentState | null,
): NextDraftAgentState | null {
  if (!metaState) return streamState;
  if (!streamState) return metaState;
  return streamState.updatedAt >= metaState.updatedAt ? streamState : metaState;
}

export class SuggestionClientStore {
  private readonly records = new Map<string, NextDraftAgentState>();
  private readonly dismissedTurns = new Map<string, string>();
  private readonly manualRunning = new Map<string, string>();
  private readonly agentReady = new Map<string, boolean>();
  private readonly ensuredAgents = new Set<string>();
  private readonly listeners = new Set<Listener>();
  private settings: NextDraftSettings = DEFAULT_NEXT_DRAFT_SETTINGS;

  private emit(): void {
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

  applySnapshot(list: readonly NextDraftAgentState[]): void {
    this.records.clear();
    for (const state of list) {
      this.records.set(state.agentId, state);
    }
    this.emit();
  }

  upsert(state: NextDraftAgentState): void {
    const existing = this.records.get(state.agentId);
    if (existing && existing.updatedAt > state.updatedAt) return;
    this.records.set(state.agentId, state);
    if (state.dismissedTurnId === null && this.dismissedTurns.get(state.agentId) === state.turnId) {
      this.dismissedTurns.delete(state.agentId);
    }
    if (state.asyncStatus !== "running") {
      this.manualRunning.delete(state.agentId);
    }
    this.emit();
  }

  hydrateFromMetadata(state: NextDraftAgentState | null): void {
    if (!state) return;
    const existing = this.records.get(state.agentId);
    if (existing && existing.updatedAt >= state.updatedAt) return;
    this.records.set(state.agentId, state);
    this.emit();
  }

  clear(agentId: string): void {
    const hadRecord = this.records.delete(agentId);
    const hadDismiss = this.dismissedTurns.delete(agentId);
    const hadRunning = this.manualRunning.delete(agentId);
    this.ensuredAgents.delete(agentId);
    if (hadRecord || hadDismiss || hadRunning) {
      this.emit();
    }
  }

  markLocalDismissed(agentId: string, turnId: string): void {
    if (this.dismissedTurns.get(agentId) === turnId) return;
    this.dismissedTurns.set(agentId, turnId);
    const current = this.records.get(agentId);
    if (current && current.turnId === turnId && current.dismissedTurnId !== turnId) {
      this.records.set(agentId, {
        ...current,
        dismissedTurnId: turnId,
        updatedAt: Date.now(),
      });
    }
    this.emit();
  }

  setManualRunning(agentId: string, profileLabel: string | null): void {
    if (profileLabel === null) {
      if (!this.manualRunning.delete(agentId)) return;
      this.emit();
      return;
    }
    this.dismissedTurns.delete(agentId);
    if (this.manualRunning.get(agentId) === profileLabel) return;
    this.manualRunning.set(agentId, profileLabel);
    this.emit();
  }

  getManualRunningProfile(agentId: string): string | null {
    return this.manualRunning.get(agentId) ?? null;
  }

  markEnsured(agentId: string): boolean {
    if (this.ensuredAgents.has(agentId)) return false;
    this.ensuredAgents.add(agentId);
    return true;
  }

  getState(agentId: string): NextDraftAgentState | null {
    const state = this.records.get(agentId) ?? null;
    if (!state) return null;
    if (this.dismissedTurns.get(agentId) === state.turnId && state.dismissedTurnId !== state.turnId) {
      return { ...state, dismissedTurnId: state.turnId };
    }
    return state;
  }

  getActiveCandidate(agentId: string): { state: NextDraftAgentState; candidate: DraftCandidate } | null {
    const state = this.getState(agentId);
    const candidate = getActiveCandidate(state);
    if (!state || !candidate) return null;
    return { state, candidate };
  }

  setSettings(next: NextDraftSettings): void {
    this.settings = next;
  }

  getSettings(): NextDraftSettings {
    return this.settings;
  }

  setAgentReady(agentId: string, isReady: boolean): void {
    this.agentReady.set(agentId, isReady);
  }

  isAgentReady(agentId: string): boolean {
    return this.agentReady.get(agentId) ?? true;
  }

  reset(): void {
    this.records.clear();
    this.dismissedTurns.clear();
    this.manualRunning.clear();
    this.agentReady.clear();
    this.ensuredAgents.clear();
    this.emit();
  }
}

export function useStreamDraftState(
  store: SuggestionClientStore,
  agentId: string,
): NextDraftAgentState | null {
  return useSyncExternalStore(
    store.subscribe,
    () => store.getState(agentId),
    () => store.getState(agentId),
  );
}

export function useManualRunningProfile(
  store: SuggestionClientStore,
  agentId: string,
): string | null {
  return useSyncExternalStore(
    store.subscribe,
    () => store.getManualRunningProfile(agentId),
    () => store.getManualRunningProfile(agentId),
  );
}
