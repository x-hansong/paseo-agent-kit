// Synced from vendor/ by scripts/sync-vendor.mjs. Do not edit directly.
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { exportSession, saveExport } from "../../../shared/modules/exporter/export";
import { preferences } from "../../../shared/modules/exporter/preferences";
import { createExport, saveSession } from "./export";

export default function contribute(server: PluginServerContext) {
  server.registerSettings(preferences);
  server.handle(exportSession, createExport);
  server.handle(saveExport, saveSession);
  return () => {};
}
