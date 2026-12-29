import { Platform } from "react-native";

const PANE_SELECTOR = '[data-testid^="workspace-pane-"]';
const TAB_PREFIX = "workspace-tab-agent_";
const SELECTED_TAB_SELECTOR = `[data-testid^="${TAB_PREFIX}"][aria-selected="true"]`;
const INPUT_SELECTOR = "textarea[data-composer-input]";
const BOX_SELECTOR = '[data-testid="message-input-root"]';
const TRAY_SELECTOR = '[data-testid="composer-attachment-tray"]';
const FULLSCREEN_SELECTOR = '[data-testid="composer-fullscreen"]';
const POPUP_SELECTOR =
  '[aria-modal="true"], [role="dialog"], [role="listbox"], [role="menu"], [data-testid="composer-autocomplete-popover"]';

interface DomElementLike {
  readonly isConnected: boolean;
  readonly tagName: string;
  readonly parentElement: DomElementLike | null;
  readonly clientWidth: number;
  readonly disabled?: boolean;
  readonly readOnly?: boolean;
  readonly value?: string;
  matches(selector: string): boolean;
  closest(selector: string): DomElementLike | null;
  querySelectorAll(selector: string): ArrayLike<DomElementLike>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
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
  readonly target: DomElementLike | null;
  preventDefault(): void;
  stopPropagation(): void;
}

interface HostDocumentLike {
  readonly activeElement: DomElementLike | null;
  readonly body?: DomElementLike;
  readonly visibilityState?: string;
  querySelectorAll(selector: string): ArrayLike<DomElementLike>;
  addEventListener(name: string, fn: (event: KeyEventLike) => void, capture: boolean): void;
  removeEventListener(name: string, fn: (event: KeyEventLike) => void, capture: boolean): void;
}

interface MutationObserverLike {
  observe(
    target: DomElementLike,
    options: { childList: boolean; subtree: boolean; attributes: boolean; attributeFilter: string[] },
  ): void;
  disconnect(): void;
}

interface WebGlobalLike {
  document?: HostDocumentLike;
  window?: {
    innerWidth: number;
    getComputedStyle(el: DomElementLike): {
      display: string;
      visibility: string;
      opacity: string;
      pointerEvents: string;
      fontSize: string;
    };
  };
  MutationObserver?: new (cb: () => void) => MutationObserverLike;
}

export interface WebInlineSuggestion {
  readonly agentId: string;
  readonly suggestionId: string;
  readonly text: string;
  readonly tabEnabled: boolean;
  readonly promptIsEmpty: boolean;
  readonly isIdle: boolean;
}

export interface WebInlineBridgeOptions {
  readonly getCandidate: (agentId: string) => WebInlineSuggestion | null;
  readonly onAccept: (agentId: string, suggestionId: string, text: string) => void;
  readonly onInlineCoverageChange: (coveredAgentIds: ReadonlySet<string>) => void;
}

interface BoundInput {
  readonly node: DomElementLike;
  readonly agentId: string;
  readonly suggestionId: string;
  readonly originalPlaceholder: string | null;
  readonly appliedPlaceholder: string;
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

function hasBlockingOverlay(g: WebGlobalLike, doc: HostDocumentLike, input: DomElementLike): boolean {
  const box = input.closest(BOX_SELECTOR);
  if (!box || input.closest(FULLSCREEN_SELECTOR)) return true;
  const trays = Array.from(box.querySelectorAll(TRAY_SELECTOR));
  if (trays.some((tray) => tray.closest(BOX_SELECTOR) === box && isElementVisible(g, tray))) {
    return true;
  }
  const popups = Array.from(doc.querySelectorAll(POPUP_SELECTOR));
  return popups.some(
    (popup) =>
      g.window?.getComputedStyle(popup).pointerEvents !== "none" && isElementVisible(g, popup),
  );
}

function fitsSingleLineRoughly(g: WebGlobalLike, input: DomElementLike, text: string): boolean {
  if (text.includes("\n")) return false;
  const width = input.clientWidth || input.getBoundingClientRect().width;
  if (width < 220) return false;
  const fontPx = Number.parseFloat(g.window?.getComputedStyle(input).fontSize ?? "14") || 14;
  // Estimate visual width: CJK characters take ~1em, ASCII ~0.58em.
  let emUnits = 0;
  for (const ch of text) {
    emUnits += ch.charCodeAt(0) > 0x2e7f ? 1.05 : 0.6;
  }
  const estimatedPx = emUnits * fontPx;
  return estimatedPx <= width - 32;
}

function discoverVisibleAgentInputs(
  g: WebGlobalLike,
  doc: HostDocumentLike,
): Map<string, DomElementLike> {
  const result = new Map<string, DomElementLike>();
  if (doc.visibilityState === "hidden") return result;

  const panes = Array.from(doc.querySelectorAll(PANE_SELECTOR)).filter((el) =>
    isElementVisible(g, el),
  );
  const scopes = panes.length > 0 ? panes : [doc];

  for (const scope of scopes) {
    const tabs = Array.from(scope.querySelectorAll(SELECTED_TAB_SELECTOR)).filter((el) =>
      isElementVisible(g, el),
    );
    if (tabs.length !== 1) continue;
    const testId = tabs[0].getAttribute("data-testid") ?? "";
    if (!testId.startsWith(TAB_PREFIX)) continue;
    const agentId = testId.slice(TAB_PREFIX.length);
    if (!agentId) continue;

    const inputs = Array.from(scope.querySelectorAll(INPUT_SELECTOR)).filter(
      (el) => !el.disabled && !el.readOnly && isElementVisible(g, el),
    );
    if (inputs.length !== 1) continue;
    result.set(agentId, inputs[0]);
  }
  return result;
}

function restorePlaceholder(binding: BoundInput): void {
  if (!binding.node.isConnected) return;
  if (binding.node.getAttribute("placeholder") !== binding.appliedPlaceholder) return;
  if (binding.originalPlaceholder === null) {
    binding.node.removeAttribute("placeholder");
  } else {
    binding.node.setAttribute("placeholder", binding.originalPlaceholder);
  }
}

export function startWebInlineBridge(options: WebInlineBridgeOptions): {
  sync: () => void;
  dispose: () => void;
} {
  const g = getWebGlobals();
  if (!g || !g.document) {
    return { sync: () => {}, dispose: () => {} };
  }
  const doc = g.document;
  const bindings = new Map<DomElementLike, BoundInput>();
  let scheduled = false;
  let disposed = false;

  const syncNow = () => {
    scheduled = false;
    if (disposed) return;

    const visibleInputs = discoverVisibleAgentInputs(g, doc);
    const nextCovered = new Set<string>();
    const activeNodes = new Set<DomElementLike>();

    for (const [agentId, input] of visibleInputs) {
      const candidate = options.getCandidate(agentId);
      const domEmpty = (input.value ?? "") === "";
      if (
        !candidate ||
        !candidate.isIdle ||
        !candidate.promptIsEmpty ||
        !domEmpty ||
        !candidate.tabEnabled ||
        hasBlockingOverlay(g, doc, input) ||
        !fitsSingleLineRoughly(g, input, candidate.text)
      ) {
        continue;
      }

      activeNodes.add(input);
      nextCovered.add(agentId);

      const existing = bindings.get(input);
      if (
        existing &&
        existing.agentId === agentId &&
        existing.suggestionId === candidate.suggestionId &&
        existing.appliedPlaceholder === candidate.text
      ) {
        if (input.getAttribute("placeholder") !== candidate.text) {
          input.setAttribute("placeholder", candidate.text);
        }
        continue;
      }

      const originalPlaceholder = existing
        ? existing.originalPlaceholder
        : input.getAttribute("placeholder");
      input.setAttribute("placeholder", candidate.text);
      bindings.set(input, {
        node: input,
        agentId,
        suggestionId: candidate.suggestionId,
        originalPlaceholder,
        appliedPlaceholder: candidate.text,
      });
    }

    for (const [node, binding] of Array.from(bindings.entries())) {
      if (!activeNodes.has(node)) {
        restorePlaceholder(binding);
        bindings.delete(node);
      }
    }

    options.onInlineCoverageChange(nextCovered);
  };

  const scheduleSync = () => {
    if (disposed || scheduled) return;
    scheduled = true;
    queueMicrotask(syncNow);
  };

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
    if (!active || !active.matches(INPUT_SELECTOR)) return;
    const binding = bindings.get(active);
    if (!binding) return;

    const candidate = options.getCandidate(binding.agentId);
    if (
      !candidate ||
      candidate.suggestionId !== binding.suggestionId ||
      !candidate.isIdle ||
      !candidate.tabEnabled ||
      !candidate.promptIsEmpty ||
      (active.value ?? "") !== "" ||
      hasBlockingOverlay(g, doc, active)
    ) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    restorePlaceholder(binding);
    bindings.delete(active);
    options.onAccept(binding.agentId, candidate.suggestionId, candidate.text);
  };

  doc.addEventListener("keydown", handleKeyDown, true);

  let observer: MutationObserverLike | null = null;
  if (g.MutationObserver && doc.body) {
    observer = new g.MutationObserver(scheduleSync);
    observer.observe(doc.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-selected", "style", "class", "hidden"],
    });
  }

  const pollTimer = setInterval(syncNow, 900);
  syncNow();

  return {
    sync: scheduleSync,
    dispose: () => {
      disposed = true;
      clearInterval(pollTimer);
      observer?.disconnect();
      doc.removeEventListener("keydown", handleKeyDown, true);
      for (const binding of bindings.values()) {
        restorePlaceholder(binding);
      }
      bindings.clear();
      options.onInlineCoverageChange(new Set());
    },
  };
}
