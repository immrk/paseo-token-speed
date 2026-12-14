import { useTranslation, type PluginComposerPillPopoverProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type {
  AggregateSpeed,
  PillBasis,
  SpeedFormula,
  StepSpeed,
} from "../shared/contracts";
import { computeCacheHitRate, selectRate } from "../shared/metrics";
import {
  formatDurationMs,
  formatElapsedCompact,
  formatPercent,
  formatRate,
  formatTokensCompact,
  formatTokensExact,
  sourceLabelKey,
  TABULAR_NUMS,
} from "./format";
import { messages } from "./i18n";
import { useSpeedData, useTokenSpeedSettings } from "./use-speed-data";

interface MetricDisplay {
  rate: number | null;
  ttftMs: number | null;
  streamMs: number | null;
  totalMs: number | null;
  outputTokens: number;
  reasoningTokens: number | null;
  cacheHitRate: number | null;
  stepCount: number;
  isAvgTtft: boolean;
}

function stepToDisplay(step: StepSpeed, formula: SpeedFormula): MetricDisplay {
  return {
    rate: selectRate(step, formula),
    ttftMs: step.ttftMs,
    streamMs: step.streamMs ?? step.totalMs,
    totalMs: step.totalMs,
    outputTokens: step.outputTokens,
    reasoningTokens: step.reasoningTokens,
    cacheHitRate: computeCacheHitRate(
      step.inputTokens,
      step.cachedTokens,
      step.cacheWriteTokens,
    ),
    stepCount: 1,
    isAvgTtft: false,
  };
}

function aggregateToDisplay(agg: AggregateSpeed, formula: SpeedFormula): MetricDisplay {
  return {
    rate: selectRate(agg, formula),
    ttftMs: agg.ttftMs,
    streamMs: agg.streamMs ?? agg.totalMs,
    totalMs: agg.totalMs,
    outputTokens: agg.outputTokens,
    reasoningTokens: agg.reasoningTokens,
    cacheHitRate: agg.cacheHitRate,
    stepCount: agg.stepCount,
    isAvgTtft: true,
  };
}

export function SpeedPopover({
  agentId,
  theme,
  host,
  layout,
  close,
}: PluginComposerPillPopoverProps) {
  const { t } = useTranslation(messages);
  const { values, canSave, update } = useTokenSpeedSettings();
  const { data, isLoading, isError, isRunning, elapsedMs } = useSpeedData(
    host.id,
    agentId,
    values.showLiveTimer,
  );

  const colors = theme.colors;
  const basis = values.pillBasis;
  const formula = values.formula;

  const activeDisplay: MetricDisplay | null = (() => {
    if (!data) return null;
    if (basis === "latest" && data.latestStep) {
      return stepToDisplay(data.latestStep, formula);
    }
    if (basis === "turn" && data.currentTurn) {
      return aggregateToDisplay(data.currentTurn, formula);
    }
    if (basis === "session" && data.session) {
      return aggregateToDisplay(data.session, formula);
    }
    if (data.latestStep) return stepToDisplay(data.latestStep, formula);
    if (data.session) return aggregateToDisplay(data.session, formula);
    return null;
  })();

  const modelName = data?.latestStep?.model ?? data?.session?.model ?? null;
  const sourceLabel = data ? t(sourceLabelKey(data.source)) : "";
  const subtitleParts = [modelName, sourceLabel].filter(Boolean);

  const recentSteps = data?.recentSteps ?? [];
  const maxRecentRate = recentSteps.reduce((max, step) => {
    const r = selectRate(step, formula);
    return r !== null && r > max ? r : max;
  }, 0);

  const basisOptions: readonly { value: PillBasis; label: string }[] = [
    { value: "latest", label: t("basisLatest") },
    { value: "turn", label: t("basisTurn") },
    { value: "session", label: t("basisSession") },
  ];

  const formulaOptions: readonly { value: SpeedFormula; label: string }[] = [
    { value: "decode", label: t("formulaDecode") },
    { value: "overall", label: t("formulaOverall") },
  ];

  const comparisonItems: readonly {
    basis: PillBasis;
    title: string;
    rate: number | null;
    meta: string;
  }[] = [
    {
      basis: "latest",
      title: t("basisLatest"),
      rate: selectRate(data?.latestStep, formula),
      meta:
        data?.latestStep?.ttftMs !== null && data?.latestStep?.ttftMs !== undefined
          ? `TTFT ${formatDurationMs(data.latestStep.ttftMs)}`
          : data?.latestStep
            ? formatDurationMs(data.latestStep.streamMs ?? data.latestStep.totalMs)
            : "—",
    },
    {
      basis: "turn",
      title: t("basisTurn"),
      rate: selectRate(data?.currentTurn, formula),
      meta: data?.currentTurn
        ? t("labelStepsCount", { count: data.currentTurn.stepCount })
        : "—",
    },
    {
      basis: "session",
      title: t("basisSession"),
      rate: selectRate(data?.session, formula),
      meta: data?.session
        ? t("labelStepsCount", { count: data.session.stepCount })
        : "—",
    },
  ];

  const containerStyle = layout.compact
    ? [styles.containerCompact, { backgroundColor: colors.surface0 }]
    : [styles.containerDesktop, { backgroundColor: colors.surface0 }];

  return (
    <View style={containerStyle}>
      {/* Fixed Header */}
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <View style={styles.headerLeft}>
          <View style={styles.titleRow}>
            <Icon name="Zap" size={15} color={colors.accent} />
            <Text
              numberOfLines={1}
              style={[styles.headerTitle, { color: colors.foreground }]}
            >
              {t("popoverTitle")}
            </Text>
          </View>
          {subtitleParts.length > 0 ? (
            <Text
              numberOfLines={1}
              style={[styles.headerSubtitle, { color: colors.foregroundMuted }]}
            >
              {subtitleParts.join(" · ")}
            </Text>
          ) : null}
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("close")}
          onPress={close}
          style={[styles.closeButton, { backgroundColor: colors.surface1 }]}
        >
          <Icon name="X" size={14} color={colors.foregroundMuted} />
        </Pressable>
      </View>

      {/* Scrollable Body */}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* Basis & Formula Switchers */}
        <View style={styles.controlsBlock}>
          <View
            style={[
              styles.segmentedRow,
              { backgroundColor: colors.surface1, borderColor: colors.border },
            ]}
          >
            {basisOptions.map((opt) => {
              const selected = basis === opt.value;
              return (
                <Pressable
                  key={opt.value}
                  accessibilityRole="button"
                  disabled={!canSave}
                  onPress={() => {
                    void update({ pillBasis: opt.value });
                  }}
                  style={[
                    styles.segmentButton,
                    selected ? { backgroundColor: colors.accent } : null,
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.segmentText,
                      {
                        color: selected
                          ? colors.accentForeground
                          : colors.foregroundMuted,
                        fontWeight: selected ? "600" : "500",
                      },
                    ]}
                  >
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.formulaLine}>
            <View
              style={[
                styles.formulaSegmented,
                { backgroundColor: colors.surface1, borderColor: colors.border },
              ]}
            >
              {formulaOptions.map((opt) => {
                const selected = formula === opt.value;
                return (
                  <Pressable
                    key={opt.value}
                    accessibilityRole="button"
                    disabled={!canSave}
                    onPress={() => {
                      void update({ formula: opt.value });
                    }}
                    style={[
                      styles.formulaButton,
                      selected ? { backgroundColor: colors.surface2 } : null,
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.formulaText,
                        {
                          color: selected ? colors.foreground : colors.foregroundMuted,
                          fontWeight: selected ? "600" : "500",
                        },
                      ]}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {isRunning && elapsedMs !== null ? (
              <View style={[styles.liveBadge, { backgroundColor: colors.surface1, borderColor: colors.border }]}>
                <View style={[styles.liveDot, { backgroundColor: colors.statusSuccess }]} />
                <Text
                  numberOfLines={1}
                  style={[styles.liveBadgeText, TABULAR_NUMS, { color: colors.foreground }]}
                >
                  {t("liveRunning", { elapsed: formatElapsedCompact(elapsedMs) })}
                </Text>
              </View>
            ) : null}
          </View>
        </View>

        {/* Loading / Error / Empty / Main Metrics */}
        {isLoading && !data ? (
          <View
            style={[
              styles.card,
              { backgroundColor: colors.surface1, borderColor: colors.border },
            ]}
          >
            <Text style={[styles.emptyBody, { color: colors.foregroundMuted }]}>
              {t("loading")}
            </Text>
          </View>
        ) : isError && !data ? (
          <View
            style={[
              styles.card,
              { backgroundColor: colors.surface1, borderColor: colors.border },
            ]}
          >
            <Text style={[styles.emptyBody, { color: colors.statusDanger }]}>
              {t("errorPrefix")}
            </Text>
          </View>
        ) : !activeDisplay ? (
          <View
            style={[
              styles.card,
              { backgroundColor: colors.surface1, borderColor: colors.border },
            ]}
          >
            <Text style={[styles.emptyTitle, { color: colors.foreground }]}>
              {t("noDataTitle")}
            </Text>
            <Text style={[styles.emptyBody, { color: colors.foregroundMuted }]}>
              {t("noDataBody")}
            </Text>
          </View>
        ) : (
          <>
            {/* Hero Speed Card */}
            <View
              style={[
                styles.card,
                { backgroundColor: colors.surface1, borderColor: colors.border },
              ]}
            >
              <View style={styles.heroTopRow}>
                <View style={styles.heroRateRow}>
                  <Text
                    style={[
                      styles.heroRateValue,
                      TABULAR_NUMS,
                      { color: colors.foreground },
                    ]}
                  >
                    {formatRate(activeDisplay.rate)}
                  </Text>
                  <Text style={[styles.heroRateUnit, { color: colors.foregroundMuted }]}>
                    {t("unitTokPerSec")}
                  </Text>
                </View>
                {activeDisplay.stepCount > 1 ? (
                  <View
                    style={[
                      styles.stepCountBadge,
                      { backgroundColor: colors.surface2 },
                    ]}
                  >
                    <Text
                      style={[
                        styles.stepCountText,
                        TABULAR_NUMS,
                        { color: colors.foregroundMuted },
                      ]}
                    >
                      {t("labelStepsCount", { count: activeDisplay.stepCount })}
                    </Text>
                  </View>
                ) : null}
              </View>

              <Text style={[styles.formulaHint, { color: colors.foregroundMuted }]}>
                {data?.hasExactTtft ? t("exactTtftHint") : t("approxDurationHint")}
              </Text>

              {/* 2x2 Key Metrics Grid */}
              <View style={[styles.metricsGrid, { borderTopColor: colors.border }]}>
                <View style={styles.metricCell}>
                  <Text style={[styles.metricLabel, { color: colors.foregroundMuted }]}>
                    {activeDisplay.isAvgTtft ? t("labelAvgTtft") : t("labelTtft")}
                  </Text>
                  <Text
                    style={[
                      styles.metricValue,
                      TABULAR_NUMS,
                      { color: colors.foreground },
                    ]}
                  >
                    {formatDurationMs(activeDisplay.ttftMs)}
                  </Text>
                </View>

                <View style={styles.metricCell}>
                  <Text style={[styles.metricLabel, { color: colors.foregroundMuted }]}>
                    {t("labelStreamTime")}
                  </Text>
                  <Text
                    style={[
                      styles.metricValue,
                      TABULAR_NUMS,
                      { color: colors.foreground },
                    ]}
                  >
                    {formatDurationMs(activeDisplay.streamMs)}
                  </Text>
                  {activeDisplay.totalMs !== null &&
                  activeDisplay.streamMs !== null &&
                  activeDisplay.totalMs > activeDisplay.streamMs + 50 ? (
                    <Text
                      style={[
                        styles.metricSub,
                        TABULAR_NUMS,
                        { color: colors.foregroundMuted },
                      ]}
                    >
                      {t("labelTotalTime")} {formatDurationMs(activeDisplay.totalMs)}
                    </Text>
                  ) : null}
                </View>

                <View style={styles.metricCell}>
                  <Text style={[styles.metricLabel, { color: colors.foregroundMuted }]}>
                    {t("labelOutputTokens")}
                  </Text>
                  <Text
                    style={[
                      styles.metricValue,
                      TABULAR_NUMS,
                      { color: colors.foreground },
                    ]}
                  >
                    {formatTokensExact(activeDisplay.outputTokens)}
                  </Text>
                  {activeDisplay.reasoningTokens !== null &&
                  activeDisplay.reasoningTokens > 0 ? (
                    <Text
                      style={[
                        styles.metricSub,
                        TABULAR_NUMS,
                        { color: colors.foregroundMuted },
                      ]}
                    >
                      {t("labelReasoningIncluded", {
                        tokens: formatTokensExact(activeDisplay.reasoningTokens),
                      })}
                    </Text>
                  ) : null}
                </View>

                <View style={styles.metricCell}>
                  <Text style={[styles.metricLabel, { color: colors.foregroundMuted }]}>
                    {t("labelCacheHitRate")}
                  </Text>
                  <Text
                    style={[
                      styles.metricValue,
                      TABULAR_NUMS,
                      {
                        color:
                          activeDisplay.cacheHitRate !== null &&
                          activeDisplay.cacheHitRate >= 0.7
                            ? colors.statusSuccess
                            : colors.foreground,
                      },
                    ]}
                  >
                    {formatPercent(activeDisplay.cacheHitRate)}
                  </Text>
                </View>
              </View>
            </View>

            {/* 3-Scope Comparison */}
            <View style={styles.sectionBlock}>
              <Text style={[styles.sectionTitle, { color: colors.foregroundMuted }]}>
                {t("comparisonTitle")}
              </Text>
              <View style={styles.comparisonRow}>
                {comparisonItems.map((item) => {
                  const selected = basis === item.basis;
                  return (
                    <Pressable
                      key={item.basis}
                      accessibilityRole="button"
                      disabled={!canSave}
                      onPress={() => {
                        void update({ pillBasis: item.basis });
                      }}
                      style={[
                        styles.comparisonCard,
                        {
                          backgroundColor: colors.surface1,
                          borderColor: selected ? colors.accent : colors.border,
                        },
                      ]}
                    >
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.comparisonLabel,
                          {
                            color: selected ? colors.accent : colors.foregroundMuted,
                          },
                        ]}
                      >
                        {item.title}
                      </Text>
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.comparisonRate,
                          TABULAR_NUMS,
                          { color: colors.foreground },
                        ]}
                      >
                        {formatRate(item.rate)}
                      </Text>
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.comparisonMeta,
                          TABULAR_NUMS,
                          { color: colors.foregroundMuted },
                        ]}
                      >
                        {item.meta}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* Recent 8 Steps */}
            {recentSteps.length > 0 ? (
              <View style={styles.sectionBlock}>
                <Text style={[styles.sectionTitle, { color: colors.foregroundMuted }]}>
                  {t("recentStepsTitle")}
                </Text>
                <View
                  style={[
                    styles.card,
                    styles.recentListCard,
                    { backgroundColor: colors.surface1, borderColor: colors.border },
                  ]}
                >
                  {recentSteps.map((step, index) => {
                    const rate = selectRate(step, formula);
                    const widthPct =
                      rate !== null && maxRecentRate > 0
                        ? Math.max(6, Math.min(100, Math.round((rate / maxRecentRate) * 100)))
                        : 0;
                    const isLatest = index === 0;
                    const detailParts: string[] = [];
                    if (step.ttftMs !== null) {
                      detailParts.push(`TTFT ${formatDurationMs(step.ttftMs)}`);
                    }
                    const dur = step.streamMs ?? step.totalMs;
                    if (dur !== null) {
                      detailParts.push(formatDurationMs(dur));
                    }
                    detailParts.push(`${formatTokensCompact(step.outputTokens)} tok`);

                    return (
                      <View
                        key={step.id}
                        style={[
                          styles.stepRow,
                          index > 0
                            ? {
                                borderTopWidth: StyleSheet.hairlineWidth,
                                borderTopColor: colors.border,
                                paddingTop: 8,
                              }
                            : null,
                        ]}
                      >
                        <View style={styles.stepTopLine}>
                          <View style={styles.stepLeftMeta}>
                            <Text
                              style={[
                                styles.stepTag,
                                TABULAR_NUMS,
                                {
                                  color: isLatest ? colors.accent : colors.foregroundMuted,
                                },
                              ]}
                            >
                              {t("labelTurnBadge", { turn: step.turnNumber })}{" "}
                              {t("labelStepBadge", { step: step.stepIndex })}
                            </Text>
                            <Text
                              style={[
                                styles.stepRate,
                                TABULAR_NUMS,
                                { color: colors.foreground },
                              ]}
                            >
                              {rate !== null
                                ? `${formatRate(rate)} ${t("unitTokPerSec")}`
                                : "—"}
                            </Text>
                          </View>
                          <Text
                            numberOfLines={1}
                            style={[
                              styles.stepRightMeta,
                              TABULAR_NUMS,
                              { color: colors.foregroundMuted },
                            ]}
                          >
                            {detailParts.join(" · ")}
                          </Text>
                        </View>

                        <View
                          style={[
                            styles.barTrack,
                            { backgroundColor: colors.surface2 },
                          ]}
                        >
                          {widthPct > 0 ? (
                            <View
                              style={[
                                styles.barFill,
                                {
                                  width: `${widthPct}%`,
                                  backgroundColor: isLatest
                                    ? colors.accent
                                    : colors.foregroundMuted,
                                },
                              ]}
                            />
                          ) : null}
                        </View>

                        {step.reasoningTokens !== null && step.reasoningTokens > 0 ? (
                          <Text
                            style={[
                              styles.stepReasoningHint,
                              TABULAR_NUMS,
                              { color: colors.foregroundMuted },
                            ]}
                          >
                            {t("labelReasoningIncluded", {
                              tokens: formatTokensExact(step.reasoningTokens),
                            })}
                          </Text>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  containerDesktop: {
    width: 392,
    maxHeight: 436,
    minHeight: 0,
    flexDirection: "column",
  },
  containerCompact: {
    flex: 1,
    minHeight: 0,
    width: "100%",
    flexDirection: "column",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  headerLeft: {
    flex: 1,
    gap: 2,
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  headerTitle: {
    fontSize: 14,
    fontWeight: "600",
  },
  headerSubtitle: {
    fontSize: 11,
  },
  closeButton: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  scroll: {
    flex: 1,
    minHeight: 0,
  },
  scrollContent: {
    padding: 14,
    gap: 12,
  },
  controlsBlock: {
    gap: 8,
  },
  segmentedRow: {
    flexDirection: "row",
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 2,
    gap: 2,
  },
  segmentButton: {
    flex: 1,
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  segmentText: {
    fontSize: 12,
  },
  formulaLine: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  formulaSegmented: {
    flexDirection: "row",
    borderRadius: 7,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 2,
    gap: 2,
  },
  formulaButton: {
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 5,
  },
  formulaText: {
    fontSize: 11,
  },
  liveBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  liveDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  liveBadgeText: {
    fontSize: 11,
    fontWeight: "500",
  },
  card: {
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    gap: 8,
  },
  heroTopRow: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: 8,
  },
  heroRateRow: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 6,
  },
  heroRateValue: {
    fontSize: 30,
    fontWeight: "700",
    lineHeight: 34,
  },
  heroRateUnit: {
    fontSize: 13,
    fontWeight: "500",
  },
  stepCountBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  stepCountText: {
    fontSize: 11,
    fontWeight: "500",
  },
  formulaHint: {
    fontSize: 11,
    lineHeight: 15,
  },
  metricsGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
    rowGap: 10,
    columnGap: 8,
  },
  metricCell: {
    width: "47%",
    gap: 2,
  },
  metricLabel: {
    fontSize: 11,
  },
  metricValue: {
    fontSize: 15,
    fontWeight: "600",
  },
  metricSub: {
    fontSize: 10,
  },
  sectionBlock: {
    gap: 6,
  },
  sectionTitle: {
    fontSize: 11,
    fontWeight: "600",
    paddingHorizontal: 2,
  },
  comparisonRow: {
    flexDirection: "row",
    gap: 8,
  },
  comparisonCard: {
    flex: 1,
    borderRadius: 8,
    borderWidth: 1,
    paddingVertical: 8,
    paddingHorizontal: 9,
    gap: 2,
  },
  comparisonLabel: {
    fontSize: 11,
    fontWeight: "500",
  },
  comparisonRate: {
    fontSize: 16,
    fontWeight: "700",
  },
  comparisonMeta: {
    fontSize: 10,
  },
  recentListCard: {
    gap: 8,
  },
  stepRow: {
    gap: 5,
  },
  stepTopLine: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  stepLeftMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 0,
  },
  stepTag: {
    fontSize: 11,
    fontWeight: "600",
  },
  stepRate: {
    fontSize: 12,
    fontWeight: "600",
  },
  stepRightMeta: {
    fontSize: 11,
    flexShrink: 1,
    textAlign: "right",
  },
  barTrack: {
    height: 5,
    borderRadius: 3,
    overflow: "hidden",
    width: "100%",
  },
  barFill: {
    height: "100%",
    borderRadius: 3,
  },
  stepReasoningHint: {
    fontSize: 10,
  },
  emptyTitle: {
    fontSize: 13,
    fontWeight: "600",
  },
  emptyBody: {
    fontSize: 12,
    lineHeight: 17,
  },
});
