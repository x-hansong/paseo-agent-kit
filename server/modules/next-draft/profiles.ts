import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PluginHookContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { hostProfileOptionSchema, type HostProfileOption } from "../../../shared/modules/next-draft/contracts.ts";

const profileSchema = hostProfileOptionSchema.extend({
  model: z.string().nullable().default(null),
  thinkingOptionId: z.string().nullable().default(null),
  modeId: z.string().optional(),
  options: z.record(z.string(), z.unknown()).optional(),
});
export type HostProfile = z.infer<typeof profileSchema>;

export async function readProfiles(paseo: PluginHookContext["paseo"]): Promise<HostProfile[]> {
  let profiles: unknown;
  try {
    profiles = (await paseo.config.get()).config.agentProfiles;
  } catch {
    try {
      const home = process.env.PASEO_HOME ?? join(homedir(), ".paseo");
      const config = JSON.parse(await readFile(join(home, "config.json"), "utf8"));
      profiles = config.daemon?.agentProfiles ?? config.agentProfiles;
    } catch {
      return [];
    }
  }
  if (!Array.isArray(profiles)) return [];
  return profiles.flatMap(value => {
    const result = profileSchema.safeParse(value);
    return result.success ? [result.data] : [];
  });
}

export function resolveProfile<T extends HostProfileOption>(
  profiles: readonly T[], { profileId, profileName }: { profileId?: string | null; profileName?: string } = {},
): T | null {
  const name = profileName?.trim().toLowerCase() || "sol";
  return profiles.find(profile => profile.id === profileId) ??
    profiles.find(profile => profile.name.trim().toLowerCase() === name) ?? null;
}

export function formatProfileProvider(profile: HostProfileOption): string {
  return profile.model && !profile.provider.includes("/") ? `${profile.provider}/${profile.model}` : profile.provider;
}
