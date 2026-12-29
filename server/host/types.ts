import type {
  PluginRpcContract,
  PluginSubscriptionContract,
  SettingsDefinition,
} from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { KitModuleMeta } from "../../shared/host/types.ts";

export interface KitPredeclaredContracts {
  readonly rpcs?: readonly PluginRpcContract<any, any>[];
  readonly subscriptions?: readonly PluginSubscriptionContract<any, any>[];
  readonly settings?: readonly SettingsDefinition<any>[];
}

export interface KitServerModule {
  readonly meta: KitModuleMeta;
  /**
   * Static list of contracts registered before ready() so cold-disabled modules
   * can be hot-enabled at runtime without a daemon reload.
   */
  readonly predeclaredContracts?: KitPredeclaredContracts;
  contributeServer(
    server: PluginServerContext,
  ): (() => void | Promise<void>) | Promise<() => void | Promise<void>>;
}
