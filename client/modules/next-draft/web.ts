import { Platform } from "react-native";

const PANE_SELECTOR = '[data-testid^="workspace-pane-"]';
const TAB_PREFIX = "workspace-tab-agent_";
const SELECTED_TAB_SELECTOR = `[data-testid^="${TAB_PREFIX}"][aria-selected="true"]`;
const INPUT_SELECTOR = "textarea[data-composer-input]";
const FULLSCREEN_SELECTOR = '[data-testid="composer-fullscreen"]';
const POPUP_SELECTOR =
  '[aria-modal="true"], [role="dialog"], [role="listbox"], [role="menu"], [data-testid="composer-autocomplete-popover"]';

interface DomElementLike {
  readonly isConnected: boolean;
  readonly parentElement: DomElementLike | null;
  readonly disabled?: boolean;
  readonly readOnly?: boolean;
  readonly value?: string;
  matches(selector: string): boolean;
  closest(selector: string): DomElementLike | null;
  querySelectorAll(selector: string): ArrayLike<DomElementLike>;
  getAttribute(name: string): string | null;
  getBoundingClientRect(): { width: number; height: number };
}

interface KeyEventLike {
  readonly key: string;
  readonly defaultPrevented: boolean;
  readonly repeat: boolean;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly isComposing: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

interface HostDocumentLike {
  readonly activeElement: DomElementLike | null;
  querySelectorAll(selector: string): ArrayLike<DomElementLike>;
  addEventListener(name: string, fn: (event: KeyEventLike) => void, capture: boolean): void;
  removeEventListener(name: string, fn: (event: KeyEventLike) => void, capture: boolean): void;
}

interface WebGlobalLike {
  document?: HostDocumentLike;
  window?: {
    getComputedStyle(el: DomElementLike): {
      display: string;
      visibility: string;
      opacity: string;
      pointerEvents: string;
    };
  };
}

export interface WebTabCandidate {
  readonly agentId: string;
  readonly turnId: string;
  readonly text: string;
  readonly tabEnabled: boolean;
  readonly promptIsEmpty: boolean;
  readonly isReady: boolean;
}

export interface WebTabBridgeOptions {
  readonly getCandidate: (agentId: string) => WebTabCandidate | null;
  readonly onAccept: (agentId: string, turnId: string, text: string) => void;
}

function getWebGlobals(): WebGlobalLike | null {
  if (Platform.OS !== "web") return null;
  const g = globalThis as unknown as WebGlobalLike;
  if (!g.window || !g.document) return null;
  return g;
}

function isElementVisible(g: WebGlobalLike, el: DomElementLike): boolean {
  if (!el.isConnected || !g.window) return false;
  const rect = el.getBoundingClientRect();
  if (!(rect.width > 0 && rect.height > 0)) return false;
  for (let cur: DomElementLike | null = el; cur; cur = cur.parentElement) {
    const css = g.window.getComputedStyle(cur);
    if (css.display === "none" || css.visibility === "hidden" || css.opacity === "0") {
      return false;
    }
  }
  return true;
}

function hasBlockingPopup(g: WebGlobalLike, doc: HostDocumentLike, input: DomElementLike): boolean {
  if (input.closest(FULLSCREEN_SELECTOR)) return true;
  const popups = Array.from(doc.querySelectorAll(POPUP_SELECTOR));
  return popups.some(
    (popup) =>
      g.window?.getComputedStyle(popup).pointerEvents !== "none" && isElementVisible(g, popup),
  );
}

function resolveFocusedAgentId(g: WebGlobalLike, doc: HostDocumentLike, input: DomElementLike): string | null {
  const scope = input.closest(PANE_SELECTOR) ?? doc;
  const tabs = Array.from(scope.querySelectorAll(SELECTED_TAB_SELECTOR)).filter((el) =>
    isElementVisible(g, el),
  );
  if (tabs.length !== 1) return null;
  const testId = tabs[0].getAttribute("data-testid") ?? "";
  if (!testId.startsWith(TAB_PREFIX)) return null;
  return testId.slice(TAB_PREFIX.length) || null;
}

/**
 * Passive Tab-to-accept listener for Desktop/Web without mutating composer DOM attributes.
 */
export function startWebTabBridge(options: WebTabBridgeOptions): {
  dispose: () => void;
} {
  const g = getWebGlobals();
  if (!g || !g.document) {
    return { dispose: () => {} };
  }
  const doc = g.document;
  let disposed = false;

  const handleKeyDown = (event: KeyEventLike) => {
    if (
      disposed ||
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      event.key !== "Tab" ||
      event.shiftKey ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey
    ) {
      return;
    }

    const active = doc.activeElement;
    if (!active || !active.matches(INPUT_SELECTOR) || active.disabled || active.readOnly) return;
    if ((active.value ?? "") !== "") return;
    if (hasBlockingPopup(g, doc, active)) return;

    const agentId = resolveFocusedAgentId(g, doc, active);
    if (!agentId) return;

    const candidate = options.getCandidate(agentId);
    if (!candidate || !candidate.tabEnabled || !candidate.isReady || !candidate.promptIsEmpty) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    options.onAccept(candidate.agentId, candidate.turnId, candidate.text);
  };

  doc.addEventListener("keydown", handleKeyDown, true);

  return {
    dispose: () => {
      disposed = true;
      doc.removeEventListener("keydown", handleKeyDown, true);
    },
  };
}
