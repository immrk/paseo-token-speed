import type { StepSpeed } from "../../shared/contracts";
import { buildStepSpeed } from "../../shared/metrics";
import type { ProviderReadResult } from "./antigravity";

const MAX_AGENTS = 128;
const MAX_STEPS_PER_AGENT = 200;
const MAX_REASONABLE_STEP_DURATION_MS = 15 * 60 * 1000;

export interface FallbackAgentSnapshot {
  id: string;
  model?: string | null;
  status: string;
  updatedAt?: string | null;
  lastUserMessageAt?: string | null;
  activeTurn?: {
    turnId: string;
    startedAt: string | null;
  } | null;
  lastUsage?: {
    inputTokens?: number;
    cachedInputTokens?: number;
    outputTokens?: number;
  } | null;
}

interface AgentUsageTracker {
  turnNumber: number;
  stepCounter: number;
  lastTurnKey: string | null;
  turnStartedAtMs: number | null;
  lastOutputTokens: number | null;
  lastInputTokens: number;
  lastCachedTokens: number;
  lastObservedAtMs: number | null;
  lastUsageUpdatedAtMs: number | null;
  steps: StepSpeed[];
  touchedAtMs: number;
}

function parseIsoMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export class FallbackReader {
  private readonly trackers = new Map<string, AgentUsageTracker>();

  observe(agent: FallbackAgentSnapshot, nowMs = Date.now()): ProviderReadResult | null {
    const tracker = this.getOrCreate(agent.id, nowMs);
    tracker.touchedAtMs = nowMs;

    const turnKey =
      agent.activeTurn?.turnId ??
      (agent.lastUserMessageAt ? `user:${agent.lastUserMessageAt}` : null);
    const activeTurnStartMs =
      parseIsoMs(agent.activeTurn?.startedAt) ?? parseIsoMs(agent.lastUserMessageAt);

    if (turnKey && turnKey !== tracker.lastTurnKey) {
      tracker.turnNumber += 1;
      tracker.lastTurnKey = turnKey;
      tracker.turnStartedAtMs = activeTurnStartMs ?? nowMs;
      tracker.lastObservedAtMs = tracker.turnStartedAtMs;
    } else if (tracker.turnStartedAtMs === null && activeTurnStartMs !== null) {
      tracker.turnStartedAtMs = activeTurnStartMs;
    }

    const usage = agent.lastUsage;
    const outputTokens =
      typeof usage?.outputTokens === "number" && Number.isFinite(usage.outputTokens)
        ? Math.max(0, Math.round(usage.outputTokens))
        : null;
    const inputTokens =
      typeof usage?.inputTokens === "number" && Number.isFinite(usage.inputTokens)
        ? Math.max(0, Math.round(usage.inputTokens))
        : 0;
    const cachedTokens =
      typeof usage?.cachedInputTokens === "number" && Number.isFinite(usage.cachedInputTokens)
        ? Math.max(0, Math.round(usage.cachedInputTokens))
        : 0;

    const updatedAtMs = parseIsoMs(agent.updatedAt) ?? nowMs;

    if (outputTokens !== null && outputTokens > 0) {
      if (tracker.lastOutputTokens === null) {
        // First observation: only emit an initial step if we have a plausible turn start bound
        const startCandidate = tracker.turnStartedAtMs;
        if (
          startCandidate !== null &&
          updatedAtMs > startCandidate &&
          updatedAtMs - startCandidate <= MAX_REASONABLE_STEP_DURATION_MS
        ) {
          this.pushStep(tracker, {
            model: agent.model ?? null,
            startedAtMs: startCandidate,
            completedAtMs: updatedAtMs,
            outputTokens,
            inputTokens: Math.max(0, inputTokens - cachedTokens),
            cachedTokens,
          });
        }
        tracker.lastOutputTokens = outputTokens;
        tracker.lastInputTokens = inputTokens;
        tracker.lastCachedTokens = cachedTokens;
        tracker.lastObservedAtMs = updatedAtMs;
        tracker.lastUsageUpdatedAtMs = updatedAtMs;
      } else if (
        outputTokens !== tracker.lastOutputTokens ||
        (updatedAtMs !== tracker.lastUsageUpdatedAtMs && outputTokens > 0 && agent.status === "idle" && tracker.steps.length === 0)
      ) {
        const deltaOutput =
          outputTokens > tracker.lastOutputTokens
            ? outputTokens - tracker.lastOutputTokens
            : outputTokens;
        const deltaInput =
          inputTokens >= tracker.lastInputTokens
            ? inputTokens - tracker.lastInputTokens
            : inputTokens;
        const deltaCached =
          cachedTokens >= tracker.lastCachedTokens
            ? cachedTokens - tracker.lastCachedTokens
            : cachedTokens;

        const baseStart = Math.max(
          tracker.lastObservedAtMs ?? 0,
          tracker.turnStartedAtMs ?? 0,
        );
        const startMs = baseStart > 0 ? baseStart : null;
        const endMs =
          startMs !== null && updatedAtMs > startMs ? updatedAtMs : nowMs;

        if (deltaOutput > 0) {
          this.pushStep(tracker, {
            model: agent.model ?? null,
            startedAtMs: startMs,
            completedAtMs: endMs,
            outputTokens: deltaOutput,
            inputTokens: Math.max(0, deltaInput - deltaCached),
            cachedTokens: deltaCached,
          });
        }

        tracker.lastOutputTokens = outputTokens;
        tracker.lastInputTokens = inputTokens;
        tracker.lastCachedTokens = cachedTokens;
        tracker.lastObservedAtMs = endMs;
        tracker.lastUsageUpdatedAtMs = updatedAtMs;
      }
    }

    if (tracker.steps.length === 0 && agent.status !== "running") {
      return null;
    }

    return {
      steps: [...tracker.steps],
      turnCount: Math.max(
        tracker.turnNumber,
        tracker.steps.reduce((max, s) => Math.max(max, s.turnNumber), 0),
      ),
      hasExactTtft: false,
      activeStepStartedAtMs:
        agent.status === "running"
          ? tracker.turnStartedAtMs ?? activeTurnStartMs ?? null
          : null,
    };
  }

  clear(): void {
    this.trackers.clear();
  }

  private pushStep(
    tracker: AgentUsageTracker,
    params: {
      model: string | null;
      startedAtMs: number | null;
      completedAtMs: number;
      outputTokens: number;
      inputTokens: number;
      cachedTokens: number;
    },
  ): void {
    tracker.stepCounter += 1;
    const durationMs =
      params.startedAtMs !== null &&
      params.completedAtMs > params.startedAtMs &&
      params.completedAtMs - params.startedAtMs <= MAX_REASONABLE_STEP_DURATION_MS
        ? params.completedAtMs - params.startedAtMs
        : null;

    tracker.steps.push(
      buildStepSpeed({
        id: `fallback-${tracker.stepCounter}-${params.completedAtMs}`,
        stepIndex: tracker.stepCounter,
        turnNumber: Math.max(1, tracker.turnNumber),
        model: params.model,
        startedAtMs: params.startedAtMs,
        completedAtMs: params.completedAtMs,
        ttftMs: null,
        streamMs: durationMs,
        outputTokens: params.outputTokens,
        reasoningTokens: null,
        inputTokens: params.inputTokens,
        cachedTokens: params.cachedTokens,
        cacheWriteTokens: 0,
      }),
    );

    if (tracker.steps.length > MAX_STEPS_PER_AGENT) {
      tracker.steps.splice(0, tracker.steps.length - MAX_STEPS_PER_AGENT);
    }
  }

  private getOrCreate(agentId: string, nowMs: number): AgentUsageTracker {
    const existing = this.trackers.get(agentId);
    if (existing) return existing;

    const created: AgentUsageTracker = {
      turnNumber: 0,
      stepCounter: 0,
      lastTurnKey: null,
      turnStartedAtMs: null,
      lastOutputTokens: null,
      lastInputTokens: 0,
      lastCachedTokens: 0,
      lastObservedAtMs: null,
      lastUsageUpdatedAtMs: null,
      steps: [],
      touchedAtMs: nowMs,
    };
    this.trackers.set(agentId, created);

    if (this.trackers.size > MAX_AGENTS) {
      let oldestId: string | null = null;
      let oldestTime = Infinity;
      for (const [id, item] of this.trackers) {
        if (item.touchedAtMs < oldestTime) {
          oldestTime = item.touchedAtMs;
          oldestId = id;
        }
      }
      if (oldestId) this.trackers.delete(oldestId);
    }

    return created;
  }
}
