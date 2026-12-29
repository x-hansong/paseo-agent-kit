import {
  type PluginChatFooterItemProps,
  type PluginComposerPillItemProps,
  useAgent,
  useComposers,
  useRpc,
  useSettings,
} from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import { dismissSuggestionRpc } from "../../../shared/modules/next-draft/contracts.ts";
import { DEFAULT_NEXT_DRAFT_SETTINGS, nextDraftSettings } from "../../../shared/modules/next-draft/settings.ts";
import { useNextDraftI18n } from "./i18n.ts";
import { evaluatePromptTransition, isSpaceAcceptActive } from "./space-accept.ts";
import {
  type SuggestionClientStore,
  useActiveSuggestion,
  useIsInlineCovered,
} from "./store.ts";

interface ControllerHookInput {
  readonly store: SuggestionClientStore;
  readonly agentId: string;
  readonly isCompact: boolean;
  readonly onWebSync: () => void;
}

function useSuggestionController({
  store,
  agentId,
  isCompact,
  onWebSync,
}: ControllerHookInput) {
  const suggestion = useActiveSuggestion(store, agentId);
  const inlineCovered = useIsInlineCovered(store, agentId);
  const agentStatus = useAgent(agentId, (agent) => agent.status);
  const isIdle = agentStatus === "idle";
  const [composer] = useComposers({ agentId });
  const settingsState = useSettings(nextDraftSettings);
  const dismissRpc = useRpc(dismissSuggestionRpc);

  const settings =
    settingsState.status === "ready" ? settingsState.values : DEFAULT_NEXT_DRAFT_SETTINGS;
  const prompt = composer?.prompt ?? "";
  const spaceAcceptActive = isSpaceAcceptActive(
    settings.spaceAcceptMode,
    Platform.OS,
    isCompact,
  );

  const acceptText = useCallback(
    (text: string, suggestionId: string) => {
      store.markLocalDismissed(agentId, suggestionId);
      if (composer) {
        composer.setPrompt(text);
        void composer
          .focus({ selection: { start: text.length, end: text.length } })
          .catch(() => {});
      }
      void dismissRpc({ agentId, turnId: suggestionId }).catch(() => {});
      onWebSync();
    },
    [agentId, composer, dismissRpc, onWebSync, store],
  );

  const dismissCurrent = useCallback(() => {
    if (!suggestion) return;
    store.markLocalDismissed(agentId, suggestion.id);
    void dismissRpc({ agentId, turnId: suggestion.id }).catch(() => {});
    onWebSync();
  }, [agentId, dismissRpc, onWebSync, store, suggestion]);

  // Track prompt transitions strictly per agentId so backspace or tab switch never misfires.
  const prevPromptRef = useRef<{ agentId: string; prompt: string }>({
    agentId,
    prompt,
  });

  useEffect(() => {
    if (prevPromptRef.current.agentId !== agentId) {
      prevPromptRef.current = { agentId, prompt };
      return;
    }
    const prevPrompt = prevPromptRef.current.prompt;
    prevPromptRef.current = { agentId, prompt };

    if (!settings.enabled || !suggestion) return;

    const action = evaluatePromptTransition({
      prevPrompt,
      nextPrompt: prompt,
      hasSuggestion: true,
      isIdle,
      spaceAcceptActive,
    });

    if (action === "accept") {
      // Pre-set prevPrompt to the accepted draft so the synchronous state update stays idempotent.
      prevPromptRef.current = { agentId, prompt: suggestion.text };
      acceptText(suggestion.text, suggestion.id);
    } else if (action === "dismiss-local") {
      store.markLocalDismissed(agentId, suggestion.id);
      onWebSync();
    }
  }, [
    acceptText,
    agentId,
    isIdle,
    onWebSync,
    prompt,
    settings.enabled,
    spaceAcceptActive,
    store,
    suggestion,
  ]);

  useEffect(() => {
    store.setSettings(settings);
    store.setAgentIdle(agentId, isIdle);
    onWebSync();
  }, [
    agentId,
    isIdle,
    onWebSync,
    prompt,
    settings,
    store,
    suggestion?.id,
  ]);

  return {
    suggestion,
    inlineCovered,
    isIdle,
    prompt,
    settings,
    spaceAcceptActive,
    acceptText,
    dismissCurrent,
  };
}

export function createNextDraftFooterComponent(
  store: SuggestionClientStore,
  onWebSync: () => void,
) {
  return function NextDraftFooter({
    agentId,
    theme,
    layout,
  }: PluginChatFooterItemProps) {
    const { t } = useNextDraftI18n();
    const {
      suggestion,
      inlineCovered,
      isIdle,
      prompt,
      settings,
      spaceAcceptActive,
      acceptText,
      dismissCurrent,
    } = useSuggestionController({
      store,
      agentId,
      isCompact: layout.compact,
      onWebSync,
    });

    const colors = theme.colors;
    const baseFont = theme.fontSize?.sm ?? 13;

    const badgeText = useMemo(() => {
      if (spaceAcceptActive) return t("footerBadgeSpace");
      if (Platform.OS === "web" && !layout.compact && settings.desktopTabAccept) {
        return t("footerBadgeTab");
      }
      return t("footerBadgeTap");
    }, [layout.compact, settings.desktopTabAccept, spaceAcceptActive, t]);

    if (!settings.enabled || !suggestion || !isIdle || prompt.length > 0) {
      return null;
    }

    const hasAlternatives = suggestion.alternatives.length > 0;
    const hideBecauseInline =
      Platform.OS === "web" &&
      !layout.compact &&
      inlineCovered &&
      !settings.showDesktopFooter &&
      !hasAlternatives;

    if (hideBecauseInline) {
      return null;
    }

    return (
      <View
        style={{
          marginTop: 8,
          gap: 6,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            borderRadius: 10,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface1,
            paddingLeft: 12,
            paddingRight: 6,
            paddingVertical: 8,
            gap: 8,
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("footerFillA11y")}
            onPress={() => acceptText(suggestion.text, suggestion.id)}
            style={{
              flex: 1,
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              minWidth: 0,
            }}
          >
            <Text
              numberOfLines={2}
              style={{
                flex: 1,
                color: colors.foreground,
                fontSize: baseFont,
                lineHeight: Math.round(baseFont * 1.38),
              }}
            >
              {suggestion.text}
            </Text>
            <View
              style={{
                borderRadius: 6,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.surface0,
                paddingHorizontal: 7,
                paddingVertical: 2,
              }}
            >
              <Text
                style={{
                  color: colors.foregroundMuted,
                  fontSize: Math.max(11, baseFont - 2),
                }}
              >
                {badgeText}
              </Text>
            </View>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("footerDismissA11y")}
            hitSlop={8}
            onPress={dismissCurrent}
            style={{
              paddingHorizontal: 6,
              paddingVertical: 4,
              borderRadius: 6,
            }}
          >
            <Text
              style={{
                color: colors.foregroundMuted,
                fontSize: baseFont + 1,
              }}
            >
              ×
            </Text>
          </Pressable>
        </View>

        {hasAlternatives ? (
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              alignItems: "center",
              gap: 6,
            }}
          >
            <Text
              style={{
                color: colors.foregroundMuted,
                fontSize: Math.max(11, baseFont - 1),
              }}
            >
              {t("footerAltPrefix")}
            </Text>
            {suggestion.alternatives.map((alt, idx) => (
              <Pressable
                key={`${suggestion.id}-alt-${idx}`}
                accessibilityRole="button"
                onPress={() => acceptText(alt, suggestion.id)}
                style={{
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.surface0,
                  paddingHorizontal: 9,
                  paddingVertical: 4,
                  maxWidth: "100%",
                }}
              >
                <Text
                  numberOfLines={1}
                  style={{
                    color: colors.foregroundMuted,
                    fontSize: Math.max(11, baseFont - 1),
                  }}
                >
                  {alt}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>
    );
  };
}

export function createNextDraftFallbackPillComponent(
  store: SuggestionClientStore,
  onWebSync: () => void,
) {
  return function NextDraftFallbackPill({
    agentId,
    layout,
  }: PluginComposerPillItemProps) {
    const {
      suggestion,
      inlineCovered,
      isIdle,
      prompt,
      settings,
      acceptText,
    } = useSuggestionController({
      store,
      agentId,
      isCompact: layout.compact,
      onWebSync,
    });

    if (!settings.enabled || !suggestion || !isIdle || prompt.length > 0) {
      return null;
    }

    if (Platform.OS === "web" && !layout.compact && inlineCovered && !settings.showDesktopFooter) {
      return null;
    }

    const compactLabel =
      suggestion.text.length > 36 ? `${suggestion.text.slice(0, 35)}…` : suggestion.text;

    return (
      <ComposerPill
        icon="Sparkles"
        label={compactLabel}
        onPress={() => acceptText(suggestion.text, suggestion.id)}
      />
    );
  };
}
