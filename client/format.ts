import type { TextStyle } from "react-native";
import type { SpeedDataSource } from "../shared/contracts";

export const TABULAR_NUMS: TextStyle = {
  fontVariant: ["tabular-nums"],
};

export function formatRate(rate: number | null | undefined): string {
  if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) {
    return "—";
  }
  if (rate >= 100) {
    return String(Math.round(rate));
  }
  return rate.toFixed(1);
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) {
    return "—";
  }
  if (ms < 1000) {
    return `${Math.round(ms)}ms`;
  }
  const seconds = ms / 1000;
  if (seconds < 60) {
    return `${seconds.toFixed(1)}s`;
  }
  const mins = Math.floor(seconds / 60);
  const remSeconds = Math.floor(seconds % 60);
  return `${mins}m${String(remSeconds).padStart(2, "0")}s`;
}

export function formatElapsedCompact(ms: number): string {
  const safe = Math.max(0, Number.isFinite(ms) ? ms : 0);
  const seconds = safe / 1000;
  if (seconds < 60) {
    return `${seconds.toFixed(1)}s`;
  }
  const mins = Math.floor(seconds / 60);
  const remSeconds = Math.floor(seconds % 60);
  return `${mins}m${String(remSeconds).padStart(2, "0")}s`;
}

export function formatTokensExact(tokens: number | null | undefined): string {
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) {
    return "—";
  }
  const rounded = Math.round(tokens);
  if (rounded >= 1_000_000) {
    return `${(rounded / 1_000_000).toFixed(2)}M`;
  }
  if (rounded >= 100_000) {
    return `${(rounded / 1000).toFixed(1)}k`;
  }
  return rounded.toLocaleString("en-US");
}

export function formatTokensCompact(tokens: number | null | undefined): string {
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) {
    return "—";
  }
  const rounded = Math.round(tokens);
  if (rounded >= 1_000_000) {
    return `${(rounded / 1_000_000).toFixed(1)}M`;
  }
  if (rounded >= 10_000) {
    return `${(rounded / 1000).toFixed(1)}k`;
  }
  if (rounded >= 1_000) {
    return `${(rounded / 1000).toFixed(1)}k`;
  }
  return String(rounded);
}

export function formatPercent(ratio: number | null | undefined): string {
  if (typeof ratio !== "number" || !Number.isFinite(ratio) || ratio < 0) {
    return "—";
  }
  const pct = Math.max(0, Math.min(100, ratio * 100));
  if (pct >= 99.95) return "100%";
  if (pct < 0.05 && pct > 0) return "<0.1%";
  return `${pct.toFixed(1)}%`;
}

export type SourceTranslationKey =
  | "sourceAntigravity"
  | "sourceClaude"
  | "sourceCodex"
  | "sourcePi"
  | "sourceFallback"
  | "sourceNone";

export function sourceLabelKey(source: SpeedDataSource): SourceTranslationKey {
  switch (source) {
    case "antigravity":
      return "sourceAntigravity";
    case "claude":
      return "sourceClaude";
    case "codex":
      return "sourceCodex";
    case "pi":
      return "sourcePi";
    case "fallback":
      return "sourceFallback";
    default:
      return "sourceNone";
  }
}
