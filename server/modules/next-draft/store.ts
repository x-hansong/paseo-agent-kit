import type { SubscriptionEvent } from "@getpaseo/plugin";
import type { SuggestionRecord, suggestionsSubscription } from "../../../shared/modules/next-draft/contracts.ts";

type Change = Exclude<SubscriptionEvent<typeof suggestionsSubscription>, { type: "snapshot" }>;
type Listener = (event: Change) => void;

export class SuggestionServerStore {
  private readonly records = new Map<string, SuggestionRecord>();
  private readonly listeners = new Set<Listener>();

  get(agentId: string): SuggestionRecord | null {
    return this.records.get(agentId) ?? null;
  }

  list(): SuggestionRecord[] {
    return [...this.records.values()];
  }

  set(record: SuggestionRecord): void {
    this.records.delete(record.agentId);
    this.records.set(record.agentId, record);
    if (this.records.size > 500) {
      const oldest = this.records.keys().next();
      if (!oldest.done) this.clear(oldest.value);
    }
    this.emit({ type: "upsert", suggestion: record });
  }

  clear(agentId: string, expectedSuggestionId?: string): boolean {
    const record = this.records.get(agentId);
    if (!record || (expectedSuggestionId !== undefined && record.id !== expectedSuggestionId)) return false;
    this.records.delete(agentId);
    this.emit({ type: "clear", agentId });
    return true;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit(event: Change): void {
    for (const listener of this.listeners) listener(event);
  }
}
