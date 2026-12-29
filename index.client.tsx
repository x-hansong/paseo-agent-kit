import type { PluginClientContext } from "@getpaseo/plugin/client";
import { CLIENT_MODULES } from "./client/host/registry.ts";
import { runClientHost } from "./client/host/runtime.tsx";

export default function contribute(client: PluginClientContext) {
  return runClientHost(client, CLIENT_MODULES);
}
