import { KIT_MODULES_BY_ID } from "../../shared/host/contracts.ts";
import contributeAgentPoliciesClient from "../modules/agent-policies/entry.tsx";
import contributeExporterClient from "../modules/exporter/entry.tsx";
import contributeNextDraftClient from "../modules/next-draft/entry.tsx";
import contributePromptManagerClient from "../modules/prompt-manager/entry.tsx";
import contributeRefForkClient from "../modules/ref-fork/entry.tsx";
import type { KitClientModule } from "./types.ts";

function requireMeta(id: string) {
  const meta = KIT_MODULES_BY_ID.get(id);
  if (!meta) throw new Error(`Missing KitModuleMeta for "${id}"`);
  return meta;
}

export const CLIENT_MODULES: readonly KitClientModule[] = [
  {
    meta: requireMeta("agent-policies"),
    contributeClient: contributeAgentPoliciesClient,
  },
  {
    meta: requireMeta("ref-fork"),
    contributeClient: contributeRefForkClient,
  },
  {
    meta: requireMeta("next-draft"),
    contributeClient: contributeNextDraftClient,
  },
  {
    meta: requireMeta("exporter"),
    contributeClient: contributeExporterClient,
  },
  {
    meta: requireMeta("prompt-manager"),
    contributeClient: contributePromptManagerClient,
  },
];
