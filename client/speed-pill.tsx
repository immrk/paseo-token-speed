import {
  useTranslation,
  type PluginComposerPillItemProps,
} from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { selectRate } from "../shared/metrics";
import {
  formatDurationMs,
  formatElapsedCompact,
  formatRate,
} from "./format";
import { messages } from "./i18n";
import { SpeedPopover } from "./speed-popover";
import { useSpeedData, useTokenSpeedSettings } from "./use-speed-data";

export function SpeedPill({
  agentId,
  host,
  openPopover,
}: PluginComposerPillItemProps) {
  const { t } = useTranslation(messages);
  const { values } = useTokenSpeedSettings();
  const { data, isRunning, elapsedMs } = useSpeedData(
    host.id,
    agentId,
    values.showLiveTimer,
  );

  const selectedMetric = (() => {
    if (!data) return null;
    if (values.pillBasis === "latest") return data.latestStep;
    if (values.pillBasis === "turn") return data.currentTurn ?? data.latestStep;
    return data.session ?? data.latestStep;
  })();

  const rate = selectRate(selectedMetric, values.formula);
  const ttftMs = selectedMetric?.ttftMs ?? null;

  const parts: string[] = [];
  if (rate !== null) {
    parts.push(`${formatRate(rate)} ${t("unitTokPerSec")}`);
    if (values.showTtftInPill && ttftMs !== null) {
      parts.push(`TTFT ${formatDurationMs(ttftMs)}`);
    }
    if (isRunning && values.showLiveTimer && elapsedMs !== null) {
      parts.push(formatElapsedCompact(elapsedMs));
    }
  } else if (isRunning && values.showLiveTimer && elapsedMs !== null) {
    parts.push(formatElapsedCompact(elapsedMs));
  } else {
    parts.push(t("pillWaiting"));
  }

  return (
    <ComposerPill
      icon="Zap"
      label={parts.join(" · ")}
      title={t("pillTooltip")}
      onPress={() => openPopover(SpeedPopover)}
    />
  );
}
