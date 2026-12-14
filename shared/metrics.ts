import type { AggregateSpeed, SpeedFormula, StepSpeed } from "./contracts";

export const MIN_DURATION_MS = 100;
export const MAX_TOK_PER_SEC = 10000;
export const MAX_RECENT_STEPS = 8;

export interface RawStepMetric {
  id: string;
  stepIndex: number;
  turnNumber: number;
  model: string | null;
  startedAtMs: number | null;
  completedAtMs: number | null;
  ttftMs: number | null;
  streamMs: number | null;
  outputTokens: number;
  reasoningTokens: number | null;
  inputTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
}

export function clampNonNegativeInt(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value);
}

export function sanitizeDurationMs(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value * 10) / 10;
}

export function computeTokPerSec(outputTokens: number, durationMs: number | null): number | null {
  if (!Number.isFinite(outputTokens) || outputTokens <= 0) return null;
  if (durationMs === null || !Number.isFinite(durationMs) || durationMs < MIN_DURATION_MS) {
    return null;
  }
  const rate = (outputTokens * 1000) / durationMs;
  if (!Number.isFinite(rate) || rate <= 0 || rate > MAX_TOK_PER_SEC) {
    return null;
  }
  return Math.round(rate * 10) / 10;
}

export function computeCacheHitRate(
  inputTokens: number,
  cachedTokens: number,
  cacheWriteTokens = 0,
): number | null {
  const uncached = Math.max(0, inputTokens);
  const cached = Math.max(0, cachedTokens);
  const write = Math.max(0, cacheWriteTokens);
  const totalInput = uncached + cached + write;
  if (totalInput <= 0) return null;
  const ratio = cached / totalInput;
  return Math.max(0, Math.min(1, Math.round(ratio * 1000) / 1000));
}

export function buildStepSpeed(raw: RawStepMetric): StepSpeed {
  const outputTokens = clampNonNegativeInt(raw.outputTokens);
  const reasoningTokens =
    raw.reasoningTokens === null ? null : clampNonNegativeInt(raw.reasoningTokens);
  const inputTokens = clampNonNegativeInt(raw.inputTokens);
  const cachedTokens = clampNonNegativeInt(raw.cachedTokens);
  const cacheWriteTokens = clampNonNegativeInt(raw.cacheWriteTokens);

  const ttftMs = sanitizeDurationMs(raw.ttftMs);
  const streamMs = sanitizeDurationMs(raw.streamMs);

  let totalMs: number | null = null;
  if (ttftMs !== null && streamMs !== null) {
    totalMs = sanitizeDurationMs(ttftMs + streamMs);
  } else if (streamMs !== null) {
    totalMs = streamMs;
  } else if (
    raw.startedAtMs !== null &&
    raw.completedAtMs !== null &&
    raw.completedAtMs >= raw.startedAtMs
  ) {
    totalMs = sanitizeDurationMs(raw.completedAtMs - raw.startedAtMs);
  }

  const decodeMs = streamMs ?? totalMs;
  const decodeTokPerSec = computeTokPerSec(outputTokens, decodeMs);
  const overallTokPerSec = computeTokPerSec(outputTokens, totalMs);

  return {
    id: raw.id,
    stepIndex: Math.max(0, Math.trunc(raw.stepIndex)),
    turnNumber: Math.max(1, Math.trunc(raw.turnNumber)),
    model: raw.model ? raw.model.trim() || null : null,
    startedAtMs:
      raw.startedAtMs !== null && Number.isFinite(raw.startedAtMs)
        ? Math.round(raw.startedAtMs)
        : null,
    completedAtMs:
      raw.completedAtMs !== null && Number.isFinite(raw.completedAtMs)
        ? Math.round(raw.completedAtMs)
        : null,
    ttftMs,
    streamMs,
    totalMs,
    outputTokens,
    reasoningTokens,
    inputTokens,
    cachedTokens,
    cacheWriteTokens,
    decodeTokPerSec,
    overallTokPerSec,
  };
}

export function aggregateSteps(
  steps: readonly StepSpeed[],
  turnNumber: number | null = null,
): AggregateSpeed | null {
  if (steps.length === 0) return null;

  let outputTokens = 0;
  let reasoningSum = 0;
  let hasReasoning = false;
  let inputTokens = 0;
  let cachedTokens = 0;
  let cacheWriteTokens = 0;

  let ttftSum = 0;
  let ttftCount = 0;

  let decodeOutputSum = 0;
  let decodeStreamSum = 0;
  let totalStreamSum = 0;
  let hasStream = false;

  let overallOutputSum = 0;
  let overallTotalSum = 0;
  let totalDurationSum = 0;
  let hasTotal = false;

  let startedAtMs: number | null = null;
  let completedAtMs: number | null = null;
  let model: string | null = null;

  for (const step of steps) {
    outputTokens += step.outputTokens;
    if (step.reasoningTokens !== null) {
      reasoningSum += step.reasoningTokens;
      hasReasoning = true;
    }
    inputTokens += step.inputTokens;
    cachedTokens += step.cachedTokens;
    cacheWriteTokens += step.cacheWriteTokens;

    if (step.ttftMs !== null) {
      ttftSum += step.ttftMs;
      ttftCount += 1;
    }

    const effectiveStreamMs = step.streamMs ?? step.totalMs;
    if (effectiveStreamMs !== null) {
      totalStreamSum += effectiveStreamMs;
      hasStream = true;
      if (step.decodeTokPerSec !== null) {
        decodeOutputSum += step.outputTokens;
        decodeStreamSum += effectiveStreamMs;
      }
    }

    if (step.totalMs !== null) {
      totalDurationSum += step.totalMs;
      hasTotal = true;
      if (step.overallTokPerSec !== null) {
        overallOutputSum += step.outputTokens;
        overallTotalSum += step.totalMs;
      }
    }

    if (step.startedAtMs !== null) {
      startedAtMs = startedAtMs === null ? step.startedAtMs : Math.min(startedAtMs, step.startedAtMs);
    }
    if (step.completedAtMs !== null) {
      completedAtMs =
        completedAtMs === null ? step.completedAtMs : Math.max(completedAtMs, step.completedAtMs);
    }
    if (step.model) {
      model = step.model;
    }
  }

  const avgTtftMs = ttftCount > 0 ? sanitizeDurationMs(ttftSum / ttftCount) : null;
  const streamMs = hasStream ? sanitizeDurationMs(totalStreamSum) : null;
  const totalMs = hasTotal ? sanitizeDurationMs(totalDurationSum) : null;

  return {
    stepCount: steps.length,
    turnNumber,
    model,
    outputTokens,
    reasoningTokens: hasReasoning ? reasoningSum : null,
    inputTokens,
    cachedTokens,
    cacheWriteTokens,
    cacheHitRate: computeCacheHitRate(inputTokens, cachedTokens, cacheWriteTokens),
    ttftMs: avgTtftMs,
    streamMs,
    totalMs,
    decodeTokPerSec: computeTokPerSec(decodeOutputSum, decodeStreamSum > 0 ? decodeStreamSum : null),
    overallTokPerSec: computeTokPerSec(
      overallOutputSum,
      overallTotalSum > 0 ? overallTotalSum : null,
    ),
    startedAtMs,
    completedAtMs,
  };
}

export function selectRate(
  metric: Pick<StepSpeed, "decodeTokPerSec" | "overallTokPerSec"> | null | undefined,
  formula: SpeedFormula,
): number | null {
  if (!metric) return null;
  if (formula === "overall") {
    return metric.overallTokPerSec ?? metric.decodeTokPerSec;
  }
  return metric.decodeTokPerSec ?? metric.overallTokPerSec;
}
