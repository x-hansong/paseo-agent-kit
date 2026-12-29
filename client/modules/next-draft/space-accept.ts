import type { SpaceAcceptMode } from "../../../shared/modules/next-draft/settings.ts";

export type PromptTransitionAction = "accept" | "dismiss-local" | "noop";

export interface PromptTransitionInput {
  readonly prevPrompt: string;
  readonly nextPrompt: string;
  readonly hasSuggestion: boolean;
  readonly isIdle: boolean;
  readonly spaceAcceptActive: boolean;
}

export function isSingleSpace(value: string): boolean {
  return value === " " || value === "\u3000";
}

export function isSpaceAcceptActive(
  mode: SpaceAcceptMode,
  platformOs: string,
  isCompact: boolean,
): boolean {
  if (mode === "off") return false;
  if (mode === "always") return true;
  return platformOs !== "web" || isCompact;
}

export function evaluatePromptTransition(
  input: PromptTransitionInput,
): PromptTransitionAction {
  if (!input.hasSuggestion || !input.isIdle) {
    return "noop";
  }
  if (input.prevPrompt === input.nextPrompt) {
    return "noop";
  }
  if (input.prevPrompt === "" && input.nextPrompt.length > 0) {
    if (input.spaceAcceptActive && isSingleSpace(input.nextPrompt)) {
      return "accept";
    }
    return "dismiss-local";
  }
  return "noop";
}
