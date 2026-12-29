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
import {
  KIT_BUNDLE_VERSION,
  kitReportClientDiagRpc,
} from "../../../shared/host/contracts.ts";
import {
  NEXT_DRAFT_METADATA_KEY,
  dismissSuggestionRpc,
  ensureSuggestionRpc,
  getActiveCandidate,
  runAsyncSuggestionRpc,
  setActiveSlotRpc,
  type DraftCandidate,
  type NextDraftAgentState,
  type NextDraftSlot,
} from "../../../shared/modules/next-draft/contracts.ts";
import {
  DEFAULT_NEXT_DRAFT_SETTINGS,
  nextDraftSettings,
} from "../../../shared/modules/next-draft/settings.ts";
import { useNextDraftI18n } from "./i18n.ts";
import { evaluatePromptTransition, isSpaceAcceptActive } from "./space-accept.ts";
import {
  type SuggestionClientStore,
  mergeDraftStates,
  parseMetadataDraftState,
  useManualRunningProfile,
  useStreamDraftState,
} from "./store.ts";

const reportedFooterKeys = new Set<string>();

interface ControllerHookInput {
  readonly store: SuggestionClientStore;
  readonly agentId: string;
  readonly isCompact: boolean;
}

function useSuggestionController({
  store,
  agentId,
  isCompact,
}: ControllerHookInput) {
  const streamState = useStreamDraftState(store, agentId);
  const manualRunningProfile = useManualRunningProfile(store, agentId);
  const agentStatus = useAgent(agentId, (agent) => agent.status);
  const rawMetadata = useAgent(agentId, (agent) => agent.metadata?.[NEXT_DRAFT_METADATA_KEY]);
  const isReady = agentStatus === "idle" || agentStatus === "closed";
  const [composer] = useComposers({ agentId });
  const settingsState = useSettings(nextDraftSettings);
  const dismissRpc = useRpc(dismissSuggestionRpc);
  const ensureRpc = useRpc(ensureSuggestionRpc);
  const runAsyncRpc = useRpc(runAsyncSuggestionRpc);
  const setSlotRpc = useRpc(setActiveSlotRpc);
  const reportDiagRpc = useRpc(kitReportClientDiagRpc);

  const settings =
    settingsState.status === "ready" ? settingsState.values : DEFAULT_NEXT_DRAFT_SETTINGS;
  const prompt = composer?.prompt ?? "";
  const spaceAcceptActive = isSpaceAcceptActive(
    settings.spaceAcceptMode,
    Platform.OS,
    isCompact,
  );

  const metaState = useMemo(() => parseMetadataDraftState(rawMetadata), [rawMetadata]);
  const state = useMemo(
    () => mergeDraftStates(metaState, streamState),
    [metaState, streamState],
  );
  const activeCandidate = useMemo(() => getActiveCandidate(state), [state]);
  const isDismissed = Boolean(state && state.dismissedTurnId === state.turnId);
  const isAsyncRunning = Boolean(manualRunningProfile || state?.asyncStatus === "running");
  const profileLabel =
    manualRunningProfile ??
    state?.asyncDraft?.profileName ??
    (settings.asyncProfileName.trim() || "Sol");

  useEffect(() => {
    if (metaState) {
      store.hydrateFromMetadata(metaState);
    }
  }, [metaState, store]);

  useEffect(() => {
    store.setSettings(settings);
    store.setAgentReady(agentId, isReady);
  }, [agentId, isReady, settings, store]);

  useEffect(() => {
    const summary =
      `agent=${agentId.slice(0, 8)} status=${String(agentStatus)} ready=${isReady ? 1 : 0}` +
      ` enabled=${settings.enabled ? 1 : 0} promptLen=${prompt.length}` +
      ` meta=${metaState ? 1 : 0} stream=${streamState ? 1 : 0}` +
      ` cand=${activeCandidate ? 1 : 0} dismissed=${isDismissed ? 1 : 0} compact=${isCompact ? 1 : 0}`;
    if (reportedFooterKeys.has(summary)) return;
    if (reportedFooterKeys.size > 50) reportedFooterKeys.clear();
    reportedFooterKeys.add(summary);
    void reportDiagRpc({
      version: KIT_BUNDLE_VERSION,
      platform: Platform.OS,
      phase: "footer",
      detail: summary,
    }).catch(() => {});
  }, [
    activeCandidate,
    agentId,
    agentStatus,
    isCompact,
    isDismissed,
    isReady,
    metaState,
    prompt.length,
    reportDiagRpc,
    settings.enabled,
    streamState,
  ]);

  // Recover legacy/cold conversations on demand (Stage 1 only; zero extra tokens).
  useEffect(() => {
    if (!settings.enabled || !isReady || state) return;
    if (!store.markEnsured(agentId)) return;
    let cancelled = false;
    void ensureRpc({ agentId })
      .then((res) => {
        if (!cancelled && res.state) {
          store.upsert(res.state);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [agentId, ensureRpc, isReady, settings.enabled, state, store]);

  const acceptText = useCallback(
    (text: string, turnId: string) => {
      store.markLocalDismissed(agentId, turnId);
      if (composer) {
        composer.setPrompt(text);
        void composer
          .focus({ selection: { start: text.length, end: text.length } })
          .catch(() => {});
      }
      void dismissRpc({ agentId, turnId }).catch(() => {});
    },
    [agentId, composer, dismissRpc, store],
  );

  const dismissCurrent = useCallback(() => {
    if (!state) return;
    store.markLocalDismissed(agentId, state.turnId);
    void dismissRpc({ agentId, turnId: state.turnId }).catch(() => {});
  }, [agentId, dismissRpc, state, store]);

  const triggerAsync = useCallback(
    (force = false) => {
      const label = settings.asyncProfileName.trim() || "Sol";
      store.setManualRunning(agentId, label);
      void runAsyncRpc({ agentId, force })
        .then((res) => {
          store.setManualRunning(agentId, null);
          if (res.state) {
            store.upsert(res.state);
          }
        })
        .catch(() => {
          store.setManualRunning(agentId, null);
        });
    },
    [agentId, runAsyncRpc, settings.asyncProfileName, store],
  );

  const selectSlot = useCallback(
    (slot: NextDraftSlot) => {
      if (!state || state.activeSlot === slot) return;
      store.upsert({ ...state, activeSlot: slot, updatedAt: Date.now() });
      void setSlotRpc({ agentId, slot })
        .then((res) => {
          if (res.state) store.upsert(res.state);
        })
        .catch(() => {});
    },
    [agentId, setSlotRpc, state, store],
  );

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

    if (!settings.enabled || !state || !activeCandidate) return;

    const action = evaluatePromptTransition({
      prevPrompt,
      nextPrompt: prompt,
      hasSuggestion: true,
      isReady,
      spaceAcceptActive,
    });

    if (action === "accept") {
      prevPromptRef.current = { agentId, prompt: activeCandidate.text };
      acceptText(activeCandidate.text, state.turnId);
    }
  }, [
    acceptText,
    activeCandidate,
    agentId,
    isReady,
    prompt,
    settings.enabled,
    spaceAcceptActive,
    state,
  ]);

  return {
    state,
    activeCandidate,
    isDismissed,
    isReady,
    isAsyncRunning,
    profileLabel,
    prompt,
    settings,
    spaceAcceptActive,
    acceptText,
    dismissCurrent,
    triggerAsync,
    selectSlot,
  };
}

function formatSourceTag(
  candidate: DraftCandidate,
  t: ReturnType<typeof useNextDraftI18n>["t"],
): string {
  if (candidate.source === "inline-tag") return t("footerSourceInline");
  if (candidate.source === "local-fallback") return t("footerSourceFallback");
  const profile = candidate.profileName || "Sol";
  if (typeof candidate.latencyMs === "number") {
    return t("footerSourceAsync", {
      profile,
      seconds: (candidate.latencyMs / 1000).toFixed(1),
    });
  }
  return t("footerSourceAsyncNoLatency", { profile });
}

interface CandidateRowProps {
  readonly candidate: DraftCandidate;
  readonly state: NextDraftAgentState;
  readonly slot: NextDraftSlot;
  readonly isActiveSlot: boolean;
  readonly showComparisonChrome: boolean;
  readonly badgeText: string;
  readonly baseFont: number;
  readonly colors: PluginChatFooterItemProps["theme"]["colors"];
  readonly t: ReturnType<typeof useNextDraftI18n>["t"];
  readonly onAccept: (text: string) => void;
  readonly onSelectSlot: () => void;
  readonly onRerun?: () => void;
  readonly onCompare?: () => void;
  readonly compareLabel?: string;
  readonly onDismiss?: () => void;
}

function CandidateRow({
  candidate,
  slot,
  isActiveSlot,
  showComparisonChrome,
  badgeText,
  baseFont,
  colors,
  t,
  onAccept,
  onSelectSlot,
  onRerun,
  onCompare,
  compareLabel,
  onDismiss,
}: CandidateRowProps) {
  const sourceLabel = formatSourceTag(candidate, t);
  const smallFont = Math.max(11, baseFont - 2);

  return (
    <View style={{ gap: 5 }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          borderRadius: 10,
          borderWidth: 1,
          borderColor:
            showComparisonChrome && isActiveSlot ? colors.accent ?? colors.border : colors.border,
          backgroundColor: colors.surface1,
          paddingLeft: 10,
          paddingRight: 6,
          paddingVertical: 7,
          gap: 8,
        }}
      >
        <Pressable
          accessibilityRole="button"
          onPress={showComparisonChrome ? onSelectSlot : () => onAccept(candidate.text)}
          style={{
            borderRadius: 6,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface0,
            paddingHorizontal: 6,
            paddingVertical: 2,
          }}
        >
          <Text
            style={{
              color:
                slot === "async"
                  ? colors.accent ?? colors.foregroundMuted
                  : colors.foregroundMuted,
              fontSize: smallFont,
              fontWeight: "500",
            }}
          >
            {sourceLabel}
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("footerFillA11y")}
          onPress={() => onAccept(candidate.text)}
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
              lineHeight: Math.round(baseFont * 1.36),
            }}
          >
            {candidate.text}
          </Text>
          {isActiveSlot ? (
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
                  fontSize: smallFont,
                }}
              >
                {badgeText}
              </Text>
            </View>
          ) : null}
        </Pressable>

        {onCompare && compareLabel ? (
          <Pressable
            accessibilityRole="button"
            onPress={onCompare}
            style={{
              borderRadius: 6,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surface0,
              paddingHorizontal: 7,
              paddingVertical: 3,
            }}
          >
            <Text style={{ color: colors.foregroundMuted, fontSize: smallFont }}>
              {compareLabel}
            </Text>
          </Pressable>
        ) : null}

        {onRerun ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("footerRerunA11y")}
            hitSlop={6}
            onPress={onRerun}
            style={{
              paddingHorizontal: 5,
              paddingVertical: 3,
              borderRadius: 6,
            }}
          >
            <Text style={{ color: colors.foregroundMuted, fontSize: baseFont }}>
              ↻
            </Text>
          </Pressable>
        ) : null}

        {onDismiss ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("footerDismissA11y")}
            hitSlop={8}
            onPress={onDismiss}
            style={{
              paddingHorizontal: 6,
              paddingVertical: 4,
              borderRadius: 6,
            }}
          >
            <Text style={{ color: colors.foregroundMuted, fontSize: baseFont + 1 }}>
              ×
            </Text>
          </Pressable>
        ) : null}
      </View>

      {candidate.alternatives.length > 0 ? (
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 6,
            paddingLeft: 4,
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
          {candidate.alternatives.map((alt, idx) => (
            <Pressable
              key={`${candidate.id}-alt-${idx}`}
              accessibilityRole="button"
              onPress={() => onAccept(alt)}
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
}

export function createNextDraftFooterComponent(store: SuggestionClientStore) {
  return function NextDraftFooter({
    agentId,
    theme,
    layout,
  }: PluginChatFooterItemProps) {
    const { t } = useNextDraftI18n();
    const {
      state,
      isDismissed,
      isReady,
      isAsyncRunning,
      profileLabel,
      prompt,
      settings,
      spaceAcceptActive,
      acceptText,
      dismissCurrent,
      triggerAsync,
      selectSlot,
    } = useSuggestionController({
      store,
      agentId,
      isCompact: layout.compact,
    });

    const colors = theme.colors;
    const baseFont = theme.fontSize?.sm ?? 13;
    const smallFont = Math.max(11, baseFont - 2);

    const badgeText = useMemo(() => {
      if (spaceAcceptActive) return t("footerBadgeSpace");
      if (Platform.OS === "web" && !layout.compact && settings.desktopTabAccept) {
        return t("footerBadgeTab");
      }
      return t("footerBadgeTap");
    }, [layout.compact, settings.desktopTabAccept, spaceAcceptActive, t]);

    if (!settings.enabled || !isReady || prompt.length > 0) {
      return null;
    }

    if (Platform.OS === "web" && !layout.compact && !settings.showDesktopFooter) {
      return null;
    }

    const primary = isDismissed ? null : state?.primary ?? null;
    const asyncDraft = isDismissed ? null : state?.asyncDraft ?? null;
    const hasBoth = Boolean(primary && asyncDraft);

    // Case 1: One or both slots have a candidate.
    if (state && (primary || asyncDraft)) {
      const effectiveActiveSlot: NextDraftSlot = hasBoth
        ? state.activeSlot
        : asyncDraft
          ? "async"
          : "primary";

      return (
        <View style={{ marginTop: 8, gap: 6 }}>
          {primary ? (
            <CandidateRow
              candidate={primary}
              state={state}
              slot="primary"
              isActiveSlot={effectiveActiveSlot === "primary"}
              showComparisonChrome={hasBoth}
              badgeText={badgeText}
              baseFont={baseFont}
              colors={colors}
              t={t}
              onAccept={(text) => acceptText(text, state.turnId)}
              onSelectSlot={() => selectSlot("primary")}
              onCompare={
                !asyncDraft && !isAsyncRunning ? () => triggerAsync(false) : undefined
              }
              compareLabel={
                !asyncDraft && !isAsyncRunning
                  ? t("footerCompareWithProfile", { profile: profileLabel })
                  : undefined
              }
              onDismiss={dismissCurrent}
            />
          ) : null}

          {asyncDraft ? (
            <CandidateRow
              candidate={asyncDraft}
              state={state}
              slot="async"
              isActiveSlot={effectiveActiveSlot === "async"}
              showComparisonChrome={hasBoth}
              badgeText={badgeText}
              baseFont={baseFont}
              colors={colors}
              t={t}
              onAccept={(text) => acceptText(text, state.turnId)}
              onSelectSlot={() => selectSlot("async")}
              onRerun={!isAsyncRunning ? () => triggerAsync(true) : undefined}
              onDismiss={!primary ? dismissCurrent : undefined}
            />
          ) : null}

          {isAsyncRunning ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.surface0,
              }}
            >
              <Text style={{ color: colors.foregroundMuted, fontSize: smallFont }}>
                {t("footerRunningWithProfile", { profile: profileLabel })}
              </Text>
            </View>
          ) : state.asyncStatus === "failed" && state.asyncError ? (
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.surface0,
              }}
            >
              <Text
                numberOfLines={1}
                style={{ flex: 1, color: colors.foregroundMuted, fontSize: smallFont }}
              >
                {t("footerFailedPrefix", { error: state.asyncError })}
              </Text>
              <Pressable accessibilityRole="button" onPress={() => triggerAsync(true)}>
                <Text style={{ color: colors.accent ?? colors.foreground, fontSize: smallFont }}>
                  {t("footerRetryButton")}
                </Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      );
    }

    // Case 2: Async prediction is currently running with no Stage 1 draft.
    if (isAsyncRunning) {
      return (
        <View
          style={{
            marginTop: 8,
            flexDirection: "row",
            alignItems: "center",
            borderRadius: 10,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface1,
            paddingHorizontal: 12,
            paddingVertical: 7,
          }}
        >
          <Text style={{ color: colors.foregroundMuted, fontSize: smallFont }}>
            {t("footerRunningWithProfile", { profile: profileLabel })}
          </Text>
        </View>
      );
    }

    // Case 3: Async prediction failed with no Stage 1 draft.
    if (!isDismissed && state?.asyncStatus === "failed" && state.asyncError) {
      return (
        <View
          style={{
            marginTop: 8,
            flexDirection: "row",
            alignItems: "center",
            borderRadius: 10,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface1,
            paddingLeft: 12,
            paddingRight: 6,
            paddingVertical: 6,
            gap: 8,
          }}
        >
          <Text
            numberOfLines={1}
            style={{ flex: 1, color: colors.foregroundMuted, fontSize: smallFont }}
          >
            {t("footerFailedPrefix", { error: state.asyncError })}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => triggerAsync(true)}
            style={{
              borderRadius: 6,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surface0,
              paddingHorizontal: 8,
              paddingVertical: 3,
            }}
          >
            <Text style={{ color: colors.foreground, fontSize: smallFont }}>
              {t("footerRetryButton")}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("footerDismissA11y")}
            hitSlop={8}
            onPress={dismissCurrent}
            style={{ paddingHorizontal: 6, paddingVertical: 3 }}
          >
            <Text style={{ color: colors.foregroundMuted, fontSize: baseFont + 1 }}>×</Text>
          </Pressable>
        </View>
      );
    }

    // Case 4: Existing conversation has no draft yet — show subtle manual trigger pill.
    if (settings.showManualTriggerOnEmpty && !isDismissed) {
      return (
        <View style={{ marginTop: 8, flexDirection: "row", alignItems: "center" }}>
          <Pressable
            accessibilityRole="button"
            onPress={() => triggerAsync(false)}
            style={{
              borderRadius: 8,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: colors.surface1,
              paddingHorizontal: 10,
              paddingVertical: 5,
            }}
          >
            <Text style={{ color: colors.foregroundMuted, fontSize: smallFont }}>
              {t("footerGenerateWithProfile", { profile: profileLabel })}
            </Text>
          </Pressable>
        </View>
      );
    }

    return null;
  };
}

export function createNextDraftFallbackPillComponent(store: SuggestionClientStore) {
  return function NextDraftFallbackPill({
    agentId,
    layout,
  }: PluginComposerPillItemProps) {
    const {
      state,
      activeCandidate,
      isReady,
      prompt,
      settings,
      acceptText,
    } = useSuggestionController({
      store,
      agentId,
      isCompact: layout.compact,
    });

    if (!settings.enabled || !state || !activeCandidate || !isReady || prompt.length > 0) {
      return null;
    }

    const compactLabel =
      activeCandidate.text.length > 36
        ? `${activeCandidate.text.slice(0, 35)}…`
        : activeCandidate.text;

    return (
      <ComposerPill
        icon="Sparkles"
        label={compactLabel}
        onPress={() => acceptText(activeCandidate.text, state.turnId)}
      />
    );
  };
}
