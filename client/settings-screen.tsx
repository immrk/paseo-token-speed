import {
  useTranslation,
  type PluginSurfaceProps,
} from "@getpaseo/plugin/client";
import {
  ScrollView,
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { StyleSheet, Text, View } from "react-native";
import type { PillBasis, SpeedFormula } from "../shared/contracts";
import { messages } from "./i18n";
import { useTokenSpeedSettings } from "./use-speed-data";

export function TokenSpeedSettingsScreen({ theme }: PluginSurfaceProps) {
  const { t } = useTranslation(messages);
  const { state, values, canSave, saveError, update } = useTokenSpeedSettings();
  const colors = theme.colors;

  const basisOptions: readonly { label: string; value: PillBasis }[] = [
    { label: t("basisLatest"), value: "latest" },
    { label: t("basisTurn"), value: "turn" },
    { label: t("basisSession"), value: "session" },
  ];

  const formulaOptions: readonly { label: string; value: SpeedFormula }[] = [
    { label: t("formulaDecode"), value: "decode" },
    { label: t("formulaOverall"), value: "overall" },
  ];

  const errorBanner =
    saveError ??
    (state.status === "error" || state.status === "invalid" ? state.error : null);

  return (
    <ScrollView
      style={[styles.scroll, { backgroundColor: colors.surface0 }]}
      contentContainerStyle={styles.content}
    >
      <SettingsSection title={t("settingsSectionDisplay")}>
        <SettingsCard>
          <SettingsSelect<PillBasis>
            label={t("settingsBasisLabel")}
            hint={t("settingsBasisHint")}
            value={values.pillBasis}
            options={basisOptions}
            disabled={!canSave}
            onValueChange={(pillBasis) => {
              void update({ pillBasis });
            }}
          />

          <SettingsSelect<SpeedFormula>
            label={t("settingsFormulaLabel")}
            hint={t("settingsFormulaHint")}
            value={values.formula}
            options={formulaOptions}
            disabled={!canSave}
            onValueChange={(formula) => {
              void update({ formula });
            }}
          />

          <SettingsSwitch
            label={t("settingsShowTtftLabel")}
            hint={t("settingsShowTtftHint")}
            value={values.showTtftInPill}
            disabled={!canSave}
            onValueChange={(showTtftInPill) => {
              void update({ showTtftInPill });
            }}
          />

          <SettingsSwitch
            label={t("settingsShowLiveTimerLabel")}
            hint={t("settingsShowLiveTimerHint")}
            value={values.showLiveTimer}
            disabled={!canSave}
            onValueChange={(showLiveTimer) => {
              void update({ showLiveTimer });
            }}
          />
        </SettingsCard>
      </SettingsSection>

      {errorBanner ? (
        <View
          style={[
            styles.errorBox,
            { backgroundColor: colors.surface1, borderColor: colors.statusDanger },
          ]}
        >
          <Text style={[styles.errorText, { color: colors.statusDanger }]}>
            {t("settingsSavedError")}: {errorBanner}
          </Text>
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: {
    flex: 1,
  },
  content: {
    padding: 16,
    gap: 16,
  },
  errorBox: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    padding: 12,
  },
  errorText: {
    fontSize: 12,
  },
});
