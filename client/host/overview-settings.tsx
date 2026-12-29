import { useState } from "react";
import { Text, View } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type PluginSurfaceProps,
  useRpc,
  useSettings,
  useSubscription,
} from "@getpaseo/plugin/client";
import {
  Loading,
  ScrollView,
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import {
  kitHostSettings,
  kitSetModuleEnabledRpc,
  kitStateSubscription,
  kitStatusRpc,
} from "../../shared/host/contracts.ts";
import type { KitStateSnapshot, OpenBeforeErrorPolicy } from "../../shared/host/types.ts";
import { useKitHostI18n } from "./i18n.ts";
import { useClientHostDiag } from "./runtime.tsx";

const STATUS_QUERY_KEY = ["paseo-agent-kit", "status"] as const;

export function KitOverviewSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const { locale, t } = useKitHostI18n();
  const clientDiag = useClientHostDiag();
  const isZh = locale.toLowerCase().startsWith("zh");
  const colors = theme.colors;
  const toast = useToast();
  const queryClient = useQueryClient();

  const fetchStatus = useRpc(kitStatusRpc);
  const toggleModule = useRpc(kitSetModuleEnabledRpc);
  const hostSettings = useSettings(kitHostSettings);
  const [liveSnapshot, setLiveSnapshot] = useState<KitStateSnapshot | null>(null);

  const statusQuery = useQuery({
    queryKey: STATUS_QUERY_KEY,
    queryFn: () => fetchStatus({}),
  });

  useSubscription(kitStateSubscription, {}, (event) => {
    if (event.type === "snapshot") {
      setLiveSnapshot(event.state);
      queryClient.setQueryData(STATUS_QUERY_KEY, event.state);
    }
  });

  const toggleMutation = useMutation({
    mutationFn: async (input: { moduleId: string; enabled: boolean }) => {
      if (hostSettings.status === "ready") {
        const nextValues = {
          ...hostSettings.values,
          enabledModules: {
            ...hostSettings.values.enabledModules,
            [input.moduleId]: input.enabled,
          },
        };
        const saved = await hostSettings.save(nextValues, hostSettings.revision);
        if (!saved) {
          throw new Error(t("saveFailed"));
        }
        return;
      }
      await toggleModule(input);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: STATUS_QUERY_KEY });
    },
    onError: (err) => {
      toast.error(
        t("toggleFailed", {
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    },
  });

  const snapshot = liveSnapshot ?? statusQuery.data ?? null;

  if (!snapshot && statusQuery.isLoading) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
        <Loading />
      </View>
    );
  }

  if (!snapshot && statusQuery.error) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.surface0, padding: layout.compact ? 16 : 24 }}>
        <Text style={{ color: colors.statusDanger, fontSize: theme.fontSize?.sm ?? 13 }}>
          {t("loadError", {
            error:
              statusQuery.error instanceof Error
                ? statusQuery.error.message
                : String(statusQuery.error),
          })}
        </Text>
      </View>
    );
  }

  const modules = snapshot?.modules ?? [];
  const currentErrorPolicy: OpenBeforeErrorPolicy =
    hostSettings.status === "ready"
      ? hostSettings.values.policiesErrorPolicy
      : (snapshot?.policiesErrorPolicy ?? "fail-open");

  const handleErrorPolicyChange = (next: string) => {
    if (hostSettings.status !== "ready") return;
    const policy: OpenBeforeErrorPolicy = next === "fail-closed" ? "fail-closed" : "fail-open";
    void hostSettings
      .save({ ...hostSettings.values, policiesErrorPolicy: policy }, hostSettings.revision)
      .then((ok) => {
        if (!ok) toast.error(t("saveFailed"));
      });
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.surface0 }}
      contentContainerStyle={{
        padding: layout.compact ? 14 : 24,
        gap: 20,
        maxWidth: 760,
        width: "100%",
        alignSelf: "center",
      }}
    >
      <SettingsSection title={t("sectionModules")}>
        <SettingsCard>
          {modules.map((mod) => {
            const title = isZh ? mod.titleZhCN : mod.title;
            const desc = isZh ? mod.descriptionZhCN : mod.description;
            const originLabel =
              mod.origin === "first-party" ? t("originFirstParty") : t("originThirdParty");
            const statusLabel =
              mod.status === "running"
                ? t("statusRunning")
                : mod.status === "failed"
                  ? t("statusFailed")
                  : t("statusDisabled");
            const hintParts = [`[${originLabel} · ${statusLabel}] ${desc}`];
            if (mod.error) {
              hintParts.push(t("bootErrorPrefix", { error: mod.error }));
            }
            if (mod.lastOpenBeforeError) {
              hintParts.push(t("openBeforeErrorPrefix", { error: mod.lastOpenBeforeError }));
            }
            const clientMod = clientDiag.modules[mod.id];
            if (clientMod?.error) {
              hintParts.push(t("clientErrorPrefix", { error: clientMod.error }));
            }
            return (
              <SettingsSwitch
                key={mod.id}
                label={title}
                hint={hintParts.join("\n")}
                value={mod.enabled}
                disabled={toggleMutation.isPending}
                onValueChange={(enabled) =>
                  toggleMutation.mutate({ moduleId: mod.id, enabled })
                }
              />
            );
          })}
        </SettingsCard>
      </SettingsSection>

      <Text style={{ color: colors.foregroundMuted, fontSize: Math.max(11, (theme.fontSize?.sm ?? 13) - 1) }}>
        {t("clientRuntimeBanner", {
          version: clientDiag.version,
          platform: clientDiag.platform,
        })}
      </Text>

      <SettingsSection title={t("sectionOpenHook")}>
        <SettingsCard>
          <SettingsSelect
            label={t("policiesErrorPolicyLabel")}
            hint={t("policiesErrorPolicyHint")}
            value={currentErrorPolicy}
            disabled={hostSettings.status !== "ready" || hostSettings.saving}
            options={[
              { label: t("policyFailOpen"), value: "fail-open" },
              { label: t("policyFailClosed"), value: "fail-closed" },
            ]}
            onValueChange={handleErrorPolicyChange}
          />
        </SettingsCard>
      </SettingsSection>
    </ScrollView>
  );
}
