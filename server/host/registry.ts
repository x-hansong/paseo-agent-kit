import { KIT_MODULES_BY_ID } from "../../shared/host/contracts.ts";
import * as policies from "../../shared/modules/agent-policies/contracts.ts";
import { agentPoliciesSettings } from "../../shared/modules/agent-policies/settings.ts";
import * as fork from "../../shared/modules/ref-fork/contracts.ts";
import { refForkSettings } from "../../shared/modules/ref-fork/settings.ts";
import * as draft from "../../shared/modules/next-draft/contracts.ts";
import { nextDraftSettings } from "../../shared/modules/next-draft/settings.ts";
import { exportSession, saveExport } from "../../shared/modules/exporter/export.ts";
import { preferences } from "../../shared/modules/exporter/preferences.ts";
import * as promptManager from "../../shared/modules/prompt-manager/prompts.ts";
import contributePolicies from "../modules/agent-policies/entry.ts";
import contributeFork from "../modules/ref-fork/entry.ts";
import contributeDraft from "../modules/next-draft/entry.ts";
import contributeExporter from "../modules/exporter/entry.ts";
import contributePromptManager from "../modules/prompt-manager/entry.ts";
import type { KitServerModule } from "./types.ts";

function metadata(id: string) {
  const meta = KIT_MODULES_BY_ID.get(id);
  if (!meta) throw new Error(`Missing module metadata: ${id}`);
  return meta;
}

export const SERVER_MODULES: readonly KitServerModule[] = [
  {
    meta: metadata("agent-policies"),
    contributeServer: contributePolicies,
    predeclaredContracts: {
      settings: [agentPoliciesSettings],
      rpcs: [
        policies.inspectAgyHookRpc, policies.syncAgyHookRpc, policies.inspectEnvironmentRpc,
        policies.readLocalOverridesRpc, policies.writeLocalOverridesRpc, policies.previewPoliciesRpc,
        policies.searchPolicyAttachmentsRpc, policies.renderPolicyAttachmentRpc,
      ],
    },
  },
  {
    meta: metadata("ref-fork"),
    contributeServer: contributeFork,
    predeclaredContracts: {
      settings: [refForkSettings],
      rpcs: [fork.inspectTurnsRpc, fork.createRefForkRpc, fork.readSnapshotPreviewRpc,
        fork.copyTurnRefRpc, fork.clearLastSelectionRpc],
    },
  },
  {
    meta: metadata("next-draft"),
    contributeServer: contributeDraft,
    predeclaredContracts: {
      settings: [nextDraftSettings],
      rpcs: [
        draft.getSuggestionRpc, draft.ensureSuggestionRpc, draft.runAsyncSuggestionRpc,
        draft.setActiveSlotRpc, draft.dismissSuggestionRpc, draft.listProfilesRpc,
      ],
      subscriptions: [draft.suggestionsSubscription],
    },
  },
  {
    meta: metadata("exporter"),
    contributeServer: contributeExporter,
    predeclaredContracts: { settings: [preferences], rpcs: [exportSession, saveExport] },
  },
  {
    meta: metadata("prompt-manager"),
    contributeServer: contributePromptManager,
    predeclaredContracts: {
      rpcs: [
        promptManager.getSettings, promptManager.saveSettings,
        promptManager.listPrompts, promptManager.listFolders, promptManager.createFolder,
        promptManager.readPrompt, promptManager.savePrompt, promptManager.importPrompts,
        promptManager.archivePrompt, promptManager.listVersions, promptManager.readVersion,
        promptManager.restoreVersion, promptManager.getGitStatus, promptManager.initGit,
        promptManager.syncGit, promptManager.getSyncState, promptManager.openSync,
        promptManager.searchPrompts,
      ],
    },
  },
];
