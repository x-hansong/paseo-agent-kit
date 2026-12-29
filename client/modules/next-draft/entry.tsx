import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Platform } from "react-native";
import {
  KIT_BUNDLE_VERSION,
  kitReportClientDiagRpc,
} from "../../../shared/host/contracts.ts";
import {
  dismissSuggestionRpc,
  runAsyncSuggestionRpc,
  setActiveSlotRpc,
  suggestionsSubscription,
} from "../../../shared/modules/next-draft/contracts.ts";
import {
  createNextDraftFallbackPillComponent,
  createNextDraftFooterComponent,
} from "./footer.tsx";
import { nextDraftMessages } from "./i18n.ts";
import { NextDraftSettingsScreen } from "./settings.tsx";
import { SuggestionClientStore } from "./store.ts";
import { startWebTabBridge } from "./web.ts";

export default function contribute(client: PluginClientContext) {
  const cleanups: Array<() => void> = [];
  const store = new SuggestionClientStore();
  let disposed = false;

  const acceptFromHost = (agentId: string, turnId: string, text: string) => {
    store.markLocalDismissed(agentId, turnId);
    const composer = client.composers({ agentId })[0];
    if (composer) {
      composer.setPrompt(text);
      void composer
        .focus({ selection: { start: text.length, end: text.length } })
        .catch(() => {});
    }
    void client.rpc(dismissSuggestionRpc, { agentId, turnId }).catch(() => {});
  };

  const dismissFromHost = (agentId: string) => {
    const state = store.getState(agentId);
    if (!state) return;
    store.markLocalDismissed(agentId, state.turnId);
    void client
      .rpc(dismissSuggestionRpc, { agentId, turnId: state.turnId })
      .catch(() => {});
  };

  const triggerAsyncFromHost = (agentId: string, profileName?: string) => {
    const label =
      profileName?.trim() || store.getSettings().asyncProfileName.trim() || "Sol";
    store.setManualRunning(agentId, label);
    void client
      .rpc(runAsyncSuggestionRpc, {
        agentId,
        ...(profileName?.trim() ? { profileName: profileName.trim() } : {}),
        force: true,
      })
      .then((res) => {
        store.setManualRunning(agentId, null);
        if (res.state) store.upsert(res.state);
      })
      .catch(() => {
        store.setManualRunning(agentId, null);
      });
  };

  const toggleSlotFromHost = (agentId: string) => {
    const state = store.getState(agentId);
    if (!state || !state.primary || !state.asyncDraft) return;
    const nextSlot = state.activeSlot === "primary" ? "async" : "primary";
    store.upsert({ ...state, activeSlot: nextSlot, updatedAt: Date.now() });
    void client
      .rpc(setActiveSlotRpc, { agentId, slot: nextSlot })
      .then((res) => {
        if (res.state) store.upsert(res.state);
      })
      .catch(() => {});
  };

  const webTabBridge = startWebTabBridge({
    getCandidate: (agentId) => {
      const settings = store.getSettings();
      if (!settings.enabled) return null;
      const active = store.getActiveCandidate(agentId);
      if (!active) return null;
      const composer = client.composers({ agentId })[0];
      const promptIsEmpty = (composer?.prompt ?? "") === "";
      return {
        agentId,
        turnId: active.state.turnId,
        text: active.candidate.text,
        tabEnabled: settings.desktopTabAccept,
        promptIsEmpty,
        isReady: store.isAgentReady(agentId),
      };
    },
    onAccept: acceptFromHost,
  });
  cleanups.push(() => webTabBridge.dispose());

  // Subscribe to daemon-pushed state stream (live status + fallback for older hosts).
  const stopSub = client.subscribe(suggestionsSubscription, {}, (event) => {
    if (disposed) return;
    if (event.type === "snapshot") {
      store.applySnapshot(event.states);
    } else if (event.type === "upsert") {
      store.upsert(event.state);
    } else if (event.type === "clear") {
      store.clear(event.agentId);
    }
  });
  cleanups.push(() => {
    if (typeof stopSub === "function") {
      stopSub();
    }
  });

  // Register Settings screen under Settings -> Plugins (keep sidebar minimal).
  try {
    cleanups.push(
      client.addSettingsScreen({
        id: "next-draft-settings",
        title: nextDraftMessages.message("pluginTitle"),
        icon: "Sparkles",
        Component: NextDraftSettingsScreen,
      }),
    );
  } catch (err) {
    const msg = err instanceof Error ? `${err.message} | ${String(err.stack ?? "").slice(0, 180)}` : String(err);
    throw new Error(`[step:addSettingsScreen] ${msg}`);
  }

  // Prefer native ChatFooterItem (>=0.21) with ComposerPillItem fallback for older clients.
  try {
    if (typeof client.addChatFooterItem === "function") {
      cleanups.push(
        client.addChatFooterItem({
          id: "next-draft-footer",
          Component: createNextDraftFooterComponent(store),
        }),
      );
    } else if (typeof client.addComposerPillItem === "function") {
      cleanups.push(
        client.addComposerPillItem({
          id: "next-draft-pill",
          title: nextDraftMessages.message("pillLabel"),
          Component: createNextDraftFallbackPillComponent(store),
        }),
      );
    }
  } catch (err) {
    const msg = err instanceof Error ? `${err.message} | ${String(err.stack ?? "").slice(0, 180)}` : String(err);
    throw new Error(`[step:addChatFooterItem] ${msg}`);
  }

  const safeRegister = (label: string, register: () => () => void) => {
    try {
      cleanups.push(register());
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[paseo-agent-kit][next-draft] ${label} failed`, err);
      void client
        .rpc(kitReportClientDiagRpc, {
          version: KIT_BUNDLE_VERSION,
          platform: Platform.OS,
          phase: "boot",
          detail: `next-draft:${label}:${msg}`,
        })
        .catch(() => {});
    }
  };

  // Native Paseo actions (guard for >=0.18.0 client compatibility).
  if (typeof client.addAction === "function") {
    safeRegister("addAction:accept", () =>
      client.addAction({
        id: "next-draft-accept-action",
        title: nextDraftMessages.message("commandAcceptTitle"),
        icon: "Sparkles",
        context: "agent",
        run({ agent }) {
          const active = store.getActiveCandidate(agent.id);
          if (!active) return;
          acceptFromHost(agent.id, active.state.turnId, active.candidate.text);
        },
      }),
    );
    safeRegister("addAction:run-async", () =>
      client.addAction({
        id: "next-draft-run-async-action",
        title: nextDraftMessages.message("commandRunAsyncTitle"),
        icon: "RefreshCw",
        context: "agent",
        run({ agent }) {
          triggerAsyncFromHost(agent.id);
        },
      }),
    );
    safeRegister("addAction:toggle-slot", () =>
      client.addAction({
        id: "next-draft-toggle-slot-action",
        title: nextDraftMessages.message("commandToggleSlotTitle"),
        icon: "ArrowLeftRight",
        context: "agent",
        run({ agent }) {
          toggleSlotFromHost(agent.id);
        },
      }),
    );
  }

  // Command Center entries for explicit keyboard / palette usage.
  safeRegister("addCommandCenterItem:accept", () =>
    client.addCommandCenterItem({
      id: "next-draft-accept",
      title: nextDraftMessages.message("commandAcceptTitle"),
      icon: "Sparkles",
      keywords: ["next", "draft", "predict", "complete", "tab", "space", "预测", "补全"],
      context: "agent",
      onSelect({ agent }) {
        const active = store.getActiveCandidate(agent.id);
        if (!active) return;
        acceptFromHost(agent.id, active.state.turnId, active.candidate.text);
      },
    }),
  );

  safeRegister("addCommandCenterItem:run-async", () =>
    client.addCommandCenterItem({
      id: "next-draft-run-async",
      title: nextDraftMessages.message("commandRunAsyncTitle"),
      icon: "RefreshCw",
      keywords: ["next", "draft", "predict", "sol", "profile", "compare", "预测", "对比"],
      context: "agent",
      onSelect({ agent }) {
        triggerAsyncFromHost(agent.id);
      },
    }),
  );

  safeRegister("addCommandCenterItem:dismiss", () =>
    client.addCommandCenterItem({
      id: "next-draft-dismiss",
      title: nextDraftMessages.message("commandDismissTitle"),
      icon: "X",
      keywords: ["next", "draft", "dismiss", "clear", "忽略", "清除"],
      context: "agent",
      onSelect({ agent }) {
        dismissFromHost(agent.id);
      },
    }),
  );

  // Slash command: /nd-predict [profileName] for ad-hoc comparison on any existing conversation.
  safeRegister("addSlashCommand:nd-predict", () =>
    client.addSlashCommand({
      name: "nd-predict",
      description: nextDraftMessages.message("slashPredictDescription"),
      argumentHint: "[profileName]",
      context: "agent",
      onSubmit({ args, agent }) {
        triggerAsyncFromHost(agent.id, args.trim() || undefined);
      },
    }),
  );

  return () => {
    disposed = true;
    for (const remove of cleanups) {
      remove();
    }
    store.reset();
  };
}
