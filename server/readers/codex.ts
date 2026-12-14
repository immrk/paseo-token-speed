import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as zlib from "node:zlib";
import type { StepSpeed } from "../../shared/contracts";
import { buildStepSpeed } from "../../shared/metrics";
import { FingerprintCache, resolveSafePath, statFingerprint } from "../fingerprint";
import { SAFE_SESSION_ID_PATTERN } from "../session-id";
import type { ProviderReadResult } from "./antigravity";

const MAX_WALK_DEPTH = 6;
const MAX_REASONABLE_STEP_DURATION_MS = 30 * 60 * 1000;
const MAX_PATH_CACHE_ENTRIES = 256;

interface CodexTokenUsage {
  input_tokens?: unknown;
  cached_input_tokens?: unknown;
  output_tokens?: unknown;
  reasoning_output_tokens?: unknown;
  total_tokens?: unknown;
}

interface CodexEventPayload {
  type?: unknown;
  model?: unknown;
  info?: {
    total_token_usage?: CodexTokenUsage;
    last_token_usage?: CodexTokenUsage;
  } | null;
  total_token_usage?: CodexTokenUsage;
  last_token_usage?: CodexTokenUsage;
  usage?: CodexTokenUsage;
}

interface CodexJsonlEntry {
  timestamp?: unknown;
  type?: unknown;
  payload?: CodexEventPayload;
}

function asNonNegNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function asOptionalNonNegNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function parseTimestampMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value > 1e12 ? value : value * 1000;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function readUtf8MaybeZstd(filePath: string): string {
  if (filePath.endsWith(".zst")) {
    const raw = readFileSync(filePath);
    const decompress = (
      zlib as unknown as { zstdDecompressSync?: (buf: Uint8Array) => Buffer }
    ).zstdDecompressSync;
    if (typeof decompress !== "function") {
      throw new Error("zstdDecompressSync is not available in this Node runtime");
    }
    return decompress(raw).toString("utf8");
  }
  return readFileSync(filePath, "utf8");
}

function matchesRolloutFile(fileName: string, sessionId: string): boolean {
  if (!fileName.startsWith("rollout-")) return false;
  return (
    fileName.endsWith(`${sessionId}.jsonl`) || fileName.endsWith(`${sessionId}.jsonl.zst`)
  );
}

export class CodexReader {
  private readonly sessionsDir: string;
  private readonly pathCache = new Map<string, string>();
  private readonly cache = new FingerprintCache<ProviderReadResult>(64);

  constructor(sessionsDir?: string) {
    this.sessionsDir = sessionsDir ?? join(homedir(), ".codex", "sessions");
  }

  read(sessionId: string | null, nativePath?: string | null): ProviderReadResult | null {
    const filePath = this.locateSessionFile(sessionId, nativePath);
    if (!filePath) return null;

    const fp = statFingerprint(filePath);
    if (!fp) return null;

    const cached = this.cache.get(filePath, fp);
    if (cached) return cached;

    try {
      const content = readUtf8MaybeZstd(filePath);
      const result = this.parseJsonl(content);
      this.cache.set(filePath, fp, result);
      return result;
    } catch {
      return this.cache.getStale(filePath) ?? null;
    }
  }

  clear(): void {
    this.pathCache.clear();
    this.cache.clear();
  }

  private locateSessionFile(
    sessionId: string | null,
    nativePath?: string | null,
  ): string | null {
    if (nativePath) {
      const safeNative = resolveSafePath(nativePath, this.sessionsDir);
      if (safeNative && statFingerprint(safeNative)) {
        return safeNative;
      }
    }

    if (!sessionId || !SAFE_SESSION_ID_PATTERN.test(sessionId)) return null;

    const cachedPath = this.pathCache.get(sessionId);
    if (cachedPath && statFingerprint(cachedPath)) {
      return cachedPath;
    }

    const found = this.walkForSession(this.sessionsDir, sessionId, 0);
    if (found) {
      const safeFound = resolveSafePath(found, this.sessionsDir);
      if (safeFound && statFingerprint(safeFound)) {
        this.pathCache.set(sessionId, safeFound);
        if (this.pathCache.size > MAX_PATH_CACHE_ENTRIES) {
          const oldest = this.pathCache.keys().next().value;
          if (oldest !== undefined) this.pathCache.delete(oldest);
        }
        return safeFound;
      }
    }
    return null;
  }

  private walkForSession(dir: string, sessionId: string, depth: number): string | null {
    if (depth > MAX_WALK_DEPTH) return null;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }

    // Check files in this directory first, then traverse subdirectories in reverse (newest dates first)
    const subdirs: string[] = [];
    for (const entry of entries) {
      if (entry.isFile() && matchesRolloutFile(entry.name, sessionId)) {
        return join(dir, entry.name);
      }
      if (entry.isDirectory()) {
        subdirs.push(entry.name);
      }
    }

    subdirs.sort((a, b) => b.localeCompare(a));
    for (const sub of subdirs) {
      const hit = this.walkForSession(join(dir, sub), sessionId, depth + 1);
      if (hit) return hit;
    }
    return null;
  }

  private parseJsonl(content: string): ProviderReadResult {
    const lines = content.split(/\r?\n/);
    let currentTurn = 0;
    let currentModel: string | null = null;
    let stepStartTsMs: number | null = null;
    let activeTaskStartedAtMs: number | null = null;
    let lastEventTsMs: number | null = null;
    let stepCounter = 0;

    let prevTotalOutput = 0;
    let prevTotalReasoning = 0;
    let prevTotalInput = 0;
    let prevTotalCached = 0;
    let seenTotalUsage = false;
    let lastNonTotalSignature = "";

    const steps: StepSpeed[] = [];

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]?.trim();
      if (!line) continue;

      let entry: CodexJsonlEntry;
      try {
        entry = JSON.parse(line) as CodexJsonlEntry;
      } catch {
        continue;
      }

      const tsMs = parseTimestampMs(entry.timestamp);
      const payload = entry.payload;

      if (entry.type === "session_meta" || entry.type === "turn_context") {
        if (typeof payload?.model === "string" && payload.model.trim()) {
          currentModel = payload.model.trim();
        }
        if (tsMs !== null) lastEventTsMs = tsMs;
        continue;
      }

      // Tool output marks the start of the next model inference step
      if (entry.type === "response_item" && payload?.type === "function_call_output") {
        if (tsMs !== null) {
          stepStartTsMs = tsMs;
          lastEventTsMs = tsMs;
        }
        continue;
      }

      const eventType =
        entry.type === "event_msg" && typeof payload?.type === "string"
          ? payload.type
          : typeof entry.type === "string"
            ? entry.type
            : "";

      if (eventType === "task_started" || eventType === "turn_started") {
        currentTurn += 1;
        if (tsMs !== null) {
          stepStartTsMs = tsMs;
          activeTaskStartedAtMs = tsMs;
          lastEventTsMs = tsMs;
        }
        continue;
      }

      if (eventType === "task_complete" || eventType === "turn_complete" || eventType === "turn_aborted") {
        activeTaskStartedAtMs = null;
        if (tsMs !== null) lastEventTsMs = tsMs;
        continue;
      }

      if (eventType === "user_message") {
        if (activeTaskStartedAtMs === null) {
          currentTurn += 1;
          if (tsMs !== null) {
            stepStartTsMs = tsMs;
            activeTaskStartedAtMs = tsMs;
          }
        }
        if (tsMs !== null) lastEventTsMs = tsMs;
        continue;
      }

      if (eventType === "token_count") {
        const totalUsage = payload?.info?.total_token_usage ?? payload?.total_token_usage;
        const lastUsage =
          payload?.info?.last_token_usage ?? payload?.last_token_usage ?? payload?.usage;

        let deltaOutput = 0;
        let deltaReasoning: number | null = null;
        let deltaInput = 0;
        let deltaCached = 0;

        if (totalUsage) {
          const curOutput = asNonNegNumber(totalUsage.output_tokens);
          const curReasoningOpt = asOptionalNonNegNumber(totalUsage.reasoning_output_tokens);
          const curInput = asNonNegNumber(totalUsage.input_tokens);
          const curCached = asNonNegNumber(totalUsage.cached_input_tokens);

          if (!seenTotalUsage) {
            deltaOutput = curOutput;
            deltaReasoning = curReasoningOpt;
            deltaInput = curInput;
            deltaCached = curCached;
            seenTotalUsage = true;
          } else {
            deltaOutput = Math.max(0, curOutput - prevTotalOutput);
            deltaReasoning =
              curReasoningOpt !== null
                ? Math.max(0, curReasoningOpt - prevTotalReasoning)
                : null;
            deltaInput = Math.max(0, curInput - prevTotalInput);
            deltaCached = Math.max(0, curCached - prevTotalCached);
          }

          prevTotalOutput = Math.max(prevTotalOutput, curOutput);
          if (curReasoningOpt !== null) {
            prevTotalReasoning = Math.max(prevTotalReasoning, curReasoningOpt);
          }
          prevTotalInput = Math.max(prevTotalInput, curInput);
          prevTotalCached = Math.max(prevTotalCached, curCached);
        } else if (lastUsage) {
          const sig = `${tsMs ?? i}:${String(lastUsage.output_tokens ?? 0)}:${String(lastUsage.input_tokens ?? 0)}`;
          if (sig === lastNonTotalSignature) continue;
          lastNonTotalSignature = sig;

          deltaOutput = asNonNegNumber(lastUsage.output_tokens);
          deltaReasoning = asOptionalNonNegNumber(lastUsage.reasoning_output_tokens);
          deltaInput = asNonNegNumber(lastUsage.input_tokens);
          deltaCached = asNonNegNumber(lastUsage.cached_input_tokens);
        }

        const effectiveOutput =
          deltaOutput > 0 ? deltaOutput : deltaReasoning !== null && deltaReasoning > 0 ? deltaReasoning : 0;

        if (effectiveOutput > 0) {
          stepCounter += 1;
          const startedAtMs = stepStartTsMs ?? lastEventTsMs;
          const completedAtMs = tsMs;
          const durationMs =
            startedAtMs !== null &&
            completedAtMs !== null &&
            completedAtMs > startedAtMs &&
            completedAtMs - startedAtMs <= MAX_REASONABLE_STEP_DURATION_MS
              ? completedAtMs - startedAtMs
              : null;

          // OpenAI / Codex input_tokens includes cached_input_tokens
          const uncachedInput = Math.max(0, deltaInput - deltaCached);

          steps.push(
            buildStepSpeed({
              id: `codex-${stepCounter}-${completedAtMs ?? i}`,
              stepIndex: stepCounter,
              turnNumber: Math.max(1, currentTurn),
              model: currentModel,
              startedAtMs,
              completedAtMs,
              ttftMs: null,
              streamMs: durationMs,
              outputTokens: effectiveOutput,
              reasoningTokens: deltaReasoning,
              inputTokens: uncachedInput,
              cachedTokens: deltaCached,
              cacheWriteTokens: 0,
            }),
          );

          if (tsMs !== null) {
            stepStartTsMs = tsMs;
          }
        }

        if (tsMs !== null) lastEventTsMs = tsMs;
        continue;
      }

      if (tsMs !== null) lastEventTsMs = tsMs;
    }

    const turnCount = Math.max(
      currentTurn,
      steps.reduce((max, s) => Math.max(max, s.turnNumber), 0),
    );

    return {
      steps,
      turnCount,
      hasExactTtft: false,
      activeStepStartedAtMs: activeTaskStartedAtMs !== null ? Math.round(activeTaskStartedAtMs) : null,
    };
  }
}
