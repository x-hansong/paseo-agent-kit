import { type PluginSurfaceProps, useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  Loading,
  ScrollView,
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import {
  listProfilesRpc,
  type HostProfileOption,
} from "../../../shared/modules/next-draft/contracts.ts";
import {
  type NextDraftSettings,
  type SpaceAcceptMode,
  nextDraftSettings,
} from "../../../shared/modules/next-draft/settings.ts";
import { useNextDraftI18n } from "./i18n.ts";

function parseDisabledProviders(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim().toLowerCase();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function formatProfileOptionLabel(profile: HostProfileOption): string {
  const target = profile.model && !profile.provider.includes("/")
    ? `${profile.provider}/${profile.model}`
    : profile.provider;
  return `${profile.name} (${target})`;
}

export function NextDraftSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const state = useSettings(nextDraftSettings);
  const listProfiles = useRpc(listProfilesRpc);
  const { t } = useNextDraftI18n();
  const toast = useToast();
  const colors = theme.colors;
  const [providerInput, setProviderInput] = useState("");
  const [profiles, setProfiles] = useState<HostProfileOption[]>([]);

  const syncedProviders =
    state.status === "ready" ? state.values.disabledProviders.join(", ") : "";

  useEffect(() => {
    setProviderInput(syncedProviders);
  }, [syncedProviders]);

  useEffect(() => {
    let cancelled = false;
    void listProfiles({})
      .then((res) => {
        if (!cancelled) setProfiles(res.profiles);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [listProfiles]);

  const currentProfileName =
    state.status === "ready" ? state.values.asyncProfileName.trim() || "Sol" : "Sol";
  const currentProfileId = state.status === "ready" ? state.values.asyncProfileId : null;

  const profileSelectOptions = useMemo(() => {
    const matched =
      profiles.find((p) => p.id === currentProfileId) ??
      profiles.find((p) => p.name.trim().toLowerCase() === currentProfileName.toLowerCase()) ??
      null;
    const options = profiles.map((p) => ({
      label: formatProfileOptionLabel(p),
      value: p.name,
    }));
    if (!matched) {
      options.unshift({
        label: t("settingsAsyncProfileMissing", { name: currentProfileName }),
        value: currentProfileName,
      });
    }
    return {
      options,
      selectedValue: matched ? matched.name : currentProfileName,
    };
  }, [currentProfileId, currentProfileName, profiles, t]);

  if (state.status === "loading") {
    return (
      <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
        <Loading />
      </View>
    );
  }

  if (state.status !== "ready") {
    return (
      <View style={{ flex: 1, backgroundColor: colors.surface0, padding: 20 }}>
        <Text style={{ color: colors.statusDanger, fontSize: theme.fontSize?.sm ?? 13 }}>
          {t("settingsLoadError", { error: state.error })}
        </Text>
      </View>
    );
  }

  const values = state.values;
  const revision = state.revision;

  const update = (patch: Partial<NextDraftSettings>, showToast = false) => {
    void state.save({ ...values, ...patch }, revision).then((ok) => {
      if (!ok) {
        toast.error(t("saveSettingsFailed"));
      } else if (showToast) {
        toast.show(t("settingsSavedToast"));
      }
    });
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.surface0 }}
      contentContainerStyle={{
        padding: layout.compact ? 14 : 24,
        gap: 20,
        maxWidth: 720,
        width: "100%",
        alignSelf: "center",
      }}
    >
      <SettingsSection title={t("settingsSectionGeneral")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("settingsEnabledLabel")}
            hint={t("settingsEnabledHint")}
            value={values.enabled}
            disabled={state.saving}
            onValueChange={(enabled) => update({ enabled })}
          />
          <SettingsSwitch
            label={t("settingsInjectLabel")}
            hint={t("settingsInjectHint")}
            value={values.injectPrompt}
            disabled={state.saving || !values.enabled}
            onValueChange={(injectPrompt) => update({ injectPrompt })}
          />
          <SettingsSwitch
            label={t("settingsFallbackLabel")}
            hint={t("settingsFallbackHint")}
            value={values.localFallback}
            disabled={state.saving || !values.enabled}
            onValueChange={(localFallback) => update({ localFallback })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settingsSectionAsync")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("settingsAsyncEnabledLabel")}
            hint={t("settingsAsyncEnabledHint")}
            value={values.asyncFallbackEnabled}
            disabled={state.saving || !values.enabled}
            onValueChange={(asyncFallbackEnabled) => update({ asyncFallbackEnabled })}
          />
          <SettingsSelect
            label={t("settingsAsyncProfileLabel")}
            hint={t("settingsAsyncProfileHint")}
            value={profileSelectOptions.selectedValue}
            disabled={state.saving || !values.enabled}
            options={profileSelectOptions.options}
            onValueChange={(name) => {
              const matched = profiles.find((p) => p.name === name);
              update({
                asyncProfileName: name,
                asyncProfileId: matched?.id ?? null,
              });
            }}
          />
          <SettingsSelect
            label={t("settingsAsyncThinkingLabel")}
            hint={t("settingsAsyncThinkingHint")}
            value={values.asyncThinkingOverride}
            disabled={state.saving || !values.enabled}
            options={[
              { label: t("settingsAsyncThinkingLow"), value: "low" },
              { label: t("settingsAsyncThinkingProfile"), value: "profile" },
            ]}
            onValueChange={(mode) =>
              update({ asyncThinkingOverride: mode as NextDraftSettings["asyncThinkingOverride"] })
            }
          />
          <SettingsSwitch
            label={t("settingsShowManualEmptyLabel")}
            hint={t("settingsShowManualEmptyHint")}
            value={values.showManualTriggerOnEmpty}
            disabled={state.saving || !values.enabled}
            onValueChange={(showManualTriggerOnEmpty) => update({ showManualTriggerOnEmpty })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settingsSectionInput")}>
        <SettingsCard>
          <SettingsSwitch
            label={t("settingsDesktopTabLabel")}
            hint={t("settingsDesktopTabHint")}
            value={values.desktopTabAccept}
            disabled={state.saving || !values.enabled}
            onValueChange={(desktopTabAccept) => update({ desktopTabAccept })}
          />
          <SettingsSelect
            label={t("settingsSpaceModeLabel")}
            hint={t("settingsSpaceModeHint")}
            value={values.spaceAcceptMode}
            disabled={state.saving || !values.enabled}
            options={[
              { label: t("settingsSpaceMobile"), value: "mobile" },
              { label: t("settingsSpaceAlways"), value: "always" },
              { label: t("settingsSpaceOff"), value: "off" },
            ]}
            onValueChange={(mode) =>
              update({ spaceAcceptMode: mode as SpaceAcceptMode })
            }
          />
          <SettingsSwitch
            label={t("settingsShowDesktopFooterLabel")}
            hint={t("settingsShowDesktopFooterHint")}
            value={values.showDesktopFooter}
            disabled={state.saving || !values.enabled}
            onValueChange={(showDesktopFooter) => update({ showDesktopFooter })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t("settingsSectionProviders")}>
        <SettingsCard>
          <View style={{ padding: 14, gap: 10 }}>
            <Text
              style={{
                color: colors.foreground,
                fontSize: theme.fontSize?.base ?? 14,
                fontWeight: "600",
              }}
            >
              {t("settingsDisabledProvidersLabel")}
            </Text>
            <Text
              style={{
                color: colors.foregroundMuted,
                fontSize: theme.fontSize?.sm ?? 13,
              }}
            >
              {t("settingsDisabledProvidersHint")}
            </Text>
            <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
              <TextInput
                value={providerInput}
                onChangeText={setProviderInput}
                placeholder={t("settingsDisabledProvidersPlaceholder")}
                placeholderTextColor={colors.foregroundMuted}
                editable={!state.saving}
                autoCapitalize="none"
                autoCorrect={false}
                style={{
                  flex: 1,
                  color: colors.foreground,
                  backgroundColor: colors.surface0,
                  borderColor: colors.border,
                  borderWidth: 1,
                  borderRadius: 8,
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  fontSize: theme.fontSize?.sm ?? 13,
                }}
              />
              <Pressable
                accessibilityRole="button"
                disabled={state.saving}
                onPress={() =>
                  update(
                    { disabledProviders: parseDisabledProviders(providerInput) },
                    true,
                  )
                }
                style={{
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.surface2 ?? colors.surface1,
                  paddingHorizontal: 12,
                  paddingVertical: 8,
                }}
              >
                <Text
                  style={{
                    color: colors.foreground,
                    fontSize: theme.fontSize?.sm ?? 13,
                    fontWeight: "500",
                  }}
                >
                  {t("settingsSaveButton")}
                </Text>
              </Pressable>
            </View>
          </View>
        </SettingsCard>
      </SettingsSection>
    </ScrollView>
  );
}
