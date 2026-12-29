import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { KitModuleMeta } from "../../shared/host/types.ts";

export interface KitClientModule {
  readonly meta: KitModuleMeta;
  contributeClient(client: PluginClientContext): () => void;
}
