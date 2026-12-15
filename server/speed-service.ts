import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { SpeedDataSource, SpeedReadOutput } from "../shared/contracts";
import { aggregateSteps, MAX_RECENT_STEPS } from "../shared/metrics";
import { AntigravityReader, type ProviderReadResult } from "./readers/antigravity";
import { ClaudeReader } from "./readers/claude";
import { CodexReader } from "./readers/codex";
import { FallbackReader, type FallbackAgentSnapshot } from "./readers/fallback";
import { PiReader } from "./readers/pi";
import { resolveSessionIdentifiers, type AgentSessionHints } from "./session-id";

export interface SpeedServiceOptions {
  antigravityDir?: string;
  claudeProjectsDir?: string;
  codexSessionsDir?: string;
  piSessionsDir?: string;
}

export type SpeedAgentInput = FallbackAgentSnapshot &
  AgentSessionHints & {
    model?: string | null;
  };

function parseIsoMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function emptyOutput(agentId: string, provider: string | null, nowMs: number): SpeedReadOutput {
  return {
    agentId,
    provider,
    source: "none",
    hasExactTtft: false,
    turnCount: 0,
    activeStepStartedAtMs: null,
    latestStep: null,
    currentTurn: null,
    session: null,
    recentSteps: [],
    updatedAtMs: nowMs,
  };
}

export class SpeedService {
  private readonly antigravity: AntigravityReader;
  private readonly claude: ClaudeReader;
  private readonly codex: CodexReader;
  private readonly pi: PiReader;
  private readonly fallback: FallbackReader;

  constructor(options: SpeedServiceOptions = {}) {
    this.antigravity = new AntigravityReader(options.antigravityDir);
    this.claude = new ClaudeReader(options.claudeProjectsDir);
    this.codex = new CodexReader(options.codexSessionsDir);
    this.pi = new PiReader(options.piSessionsDir);
    this.fallback = new FallbackReader();
  }

  async read(
    agentId: string,
    paseo: PluginHandlerContext["paseo"],
  ): Promise<SpeedReadOutput> {
    const nowMs = Date.now();
    try {
      const refreshed = await paseo.agents.ref(agentId).refresh();
      const agent = refreshed?.agent ?? null;
      if (!agent) {
        return emptyOutput(agentId, null, nowMs);
      }
      return this.readFromAgent(agent, nowMs);
    } catch {
      return emptyOutput(agentId, null, nowMs);
    }
  }

  readFromAgent(agent: SpeedAgentInput, nowMs = Date.now()): SpeedReadOutput {
    const ids = resolveSessionIdentifiers(agent);
    const provider = ids.provider ?? agent.provider ?? null;

    let source: SpeedDataSource = "none";
    let readResult: ProviderReadResult | null = null;

    if (ids.provider === "antigravity" && ids.uuid) {
      const res = this.antigravity.read(ids.uuid);
      if (res) {
        readResult = res;
        source = "antigravity";
      }
    } else if (ids.provider === "claude" && (ids.sessionId || ids.nativePath)) {
      const res = this.claude.read(ids.sessionId, agent.cwd, ids.nativePath);
      if (res) {
        readResult = res;
        source = "claude";
      }
    } else if (ids.provider === "codex" && (ids.sessionId || ids.nativePath)) {
      const res = this.codex.read(ids.sessionId, ids.nativePath);
      if (res) {
        readResult = res;
        source = "codex";
      }
    } else if (ids.provider === "pi" && (ids.sessionId || ids.nativePath)) {
      const res = this.pi.read(ids.sessionId, ids.nativePath);
      if (res) {
        readResult = res;
        source = "pi";
      }
    }

    if (!readResult || readResult.steps.length === 0) {
      const fallbackRes = this.fallback.observe(agent, nowMs);
      if (fallbackRes && fallbackRes.steps.length > 0) {
        readResult = fallbackRes;
        source = "fallback";
      } else if (!readResult && fallbackRes) {
        readResult = fallbackRes;
        source = "fallback";
      }
    }

    const steps = readResult?.steps ?? [];
    const latestStep = steps.length > 0 ? steps[steps.length - 1] ?? null : null;
    const currentTurnSteps = latestStep
      ? steps.filter((step) => step.turnNumber === latestStep.turnNumber)
      : [];
    const currentTurn = latestStep
      ? aggregateSteps(currentTurnSteps, latestStep.turnNumber)
      : null;
    const session = aggregateSteps(steps, null);
    const recentSteps = steps.slice(-MAX_RECENT_STEPS).reverse();

    const isRunning = agent.status === "running";
    let activeStepStartedAtMs: number | null = null;
    if (isRunning) {
      if (readResult?.activeStepStartedAtMs !== null && readResult?.activeStepStartedAtMs !== undefined) {
        activeStepStartedAtMs = readResult.activeStepStartedAtMs;
      } else {
        const turnStartMs =
          parseIsoMs(agent.activeTurn?.startedAt) ?? parseIsoMs(agent.lastUserMessageAt);
        const latestDoneMs = latestStep?.completedAtMs ?? null;
        if (turnStartMs !== null && latestDoneMs !== null) {
          activeStepStartedAtMs = Math.max(turnStartMs, latestDoneMs);
        } else {
          activeStepStartedAtMs = turnStartMs ?? latestDoneMs;
        }
      }
    }

    const turnCount = Math.max(
      readResult?.turnCount ?? 0,
      latestStep?.turnNumber ?? 0,
    );

    return {
      agentId: agent.id,
      provider,
      source,
      hasExactTtft: readResult?.hasExactTtft ?? false,
      turnCount,
      activeStepStartedAtMs,
      latestStep,
      currentTurn,
      session,
      recentSteps,
      updatedAtMs: nowMs,
    };
  }

  clear(): void {
    this.antigravity.clear();
    this.claude.clear();
    this.codex.clear();
    this.pi.clear();
    this.fallback.clear();
  }
}
