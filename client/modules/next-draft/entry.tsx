import type { PluginClientContext } from "@getpaseo/plugin/client";
import {
  dismissSuggestionRpc,
  suggestionsSubscription,
} from "../../../shared/modules/next-draft/contracts.ts";
import {
  createNextDraftFallbackPillComponent,
  createNextDraftFooterComponent,
} from "./footer.tsx";
import { nextDraftMessages } from "./i18n.ts";
import { NextDraftSettingsScreen } from "./settings.tsx";
import { SuggestionClientStore } from "./store.ts";
import { startWebInlineBridge } from "./web.ts";

export default function contribute(client: PluginClientContext) {
  const cleanups: Array<() => void> = [];
  const store = new SuggestionClientStore();
  let disposed = false;

  const acceptFromHost = (agentId: string, suggestionId: string, text: string) => {
    store.markLocalDismissed(agentId, suggestionId);
    const composer = client.composers({ agentId })[0];
    if (composer) {
      composer.setPrompt(text);
      void composer
        .focus({ selection: { start: text.length, end: text.length } })
        .catch(() => {});
    }
    void client.rpc(dismissSuggestionRpc, { agentId, suggestionId }).catch(() => {});
    webBridge.sync();
  };

  const webBridge = startWebInlineBridge({
    getCandidate: (agentId) => {
      const settings = store.getSettings();
      if (!settings.enabled) return null;
      const rec = store.getActive(agentId);
      if (!rec) return null;
      const composer = client.composers({ agentId })[0];
      const promptIsEmpty = (composer?.prompt ?? "") === "";
      return {
        agentId,
        suggestionId: rec.id,
        text: rec.text,
        tabEnabled: settings.desktopTabAccept,
        promptIsEmpty,
        isIdle: store.isAgentIdle(agentId),
      };
    },
    onAccept: acceptFromHost,
    onInlineCoverageChange: (covered) => {
      store.setInlineAgents(covered);
    },
  });
  cleanups.push(() => webBridge.dispose());

  // Subscribe to daemon-pushed suggestions stream.
  const stopSub = client.subscribe(suggestionsSubscription, {}, (event) => {
    if (disposed) return;
    if (event.type === "snapshot") {
      store.applySnapshot(event.suggestions);
    } else if (event.type === "upsert") {
      store.upsert(event.suggestion);
    } else if (event.type === "clear") {
      store.clear(event.agentId);
    }
    webBridge.sync();
  });
  cleanups.push(() => {
    if (typeof stopSub === "function") {
      stopSub();
    }
  });

  // Register Settings screen under Settings -> Plugins (keep sidebar minimal).
  cleanups.push(
    client.addSettingsScreen({
      id: "next-draft-settings",
      title: nextDraftMessages.message("pluginTitle"),
      icon: "Sparkles",
      Component: NextDraftSettingsScreen,
    }),
  );

  // Prefer ChatFooterItem (>=0.21) with ComposerPillItem fallback for older clients.
  if (typeof client.addChatFooterItem === "function") {
    cleanups.push(
      client.addChatFooterItem({
        id: "next-draft-footer",
        Component: createNextDraftFooterComponent(store, webBridge.sync),
      }),
    );
  } else if (typeof client.addComposerPillItem === "function") {
    cleanups.push(
      client.addComposerPillItem({
        id: "next-draft-pill",
        title: nextDraftMessages.message("pillLabel"),
        Component: createNextDraftFallbackPillComponent(store, webBridge.sync),
      }),
    );
  }

  // Command Center entries for explicit keyboard / palette acceptance or dismissal.
  cleanups.push(
    client.addCommandCenterItem({
      id: "next-draft-accept",
      title: nextDraftMessages.message("commandAcceptTitle"),
      icon: "Sparkles",
      keywords: ["next", "draft", "predict", "complete", "tab", "space", "预测", "补全"],
      context: "agent",
      onSelect({ agent }) {
        const rec = store.getActive(agent.id);
        if (!rec) return;
        acceptFromHost(agent.id, rec.id, rec.text);
      },
    }),
  );

  cleanups.push(
    client.addCommandCenterItem({
      id: "next-draft-dismiss",
      title: nextDraftMessages.message("commandDismissTitle"),
      icon: "X",
      keywords: ["next", "draft", "dismiss", "clear", "忽略", "清除"],
      context: "agent",
      onSelect({ agent }) {
        const rec = store.getActive(agent.id);
        if (!rec) return;
        store.markLocalDismissed(agent.id, rec.id);
        void client
          .rpc(dismissSuggestionRpc, { agentId: agent.id, suggestionId: rec.id })
          .catch(() => {});
        webBridge.sync();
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
