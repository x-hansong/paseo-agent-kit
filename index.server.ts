import type { PluginServerContext } from "@getpaseo/plugin/server";
import { SERVER_MODULES } from "./server/host/registry.ts";
import { runServerHost } from "./server/host/runtime.ts";

export default function contribute(server: PluginServerContext) {
  return runServerHost(server, SERVER_MODULES);
}
