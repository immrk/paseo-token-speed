import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { StepSpeed } from "../../shared/contracts";
import { buildStepSpeed } from "../../shared/metrics";
import { FingerprintCache, resolveSafePath, statFingerprint } from "../fingerprint";
import { SAFE_SESSION_ID_PATTERN } from "../session-id";
import type { ProviderReadResult } from "./antigravity";

const MAX_REASONABLE_STEP_DURATION_MS = 30 * 60 * 1000;
const MAX_PATH_CACHE_ENTRIES = 256;

interface PiUsagePayload {
  input?: unknown;
  output?: unknown;
  reasoning?: unknown;
  cacheRead?: unknown;
  cacheWrite?: unknown;
}

interface PiJsonlEntry {
  type?: unknown;
  id?: unknown;
  parentId?: unknown;
  timestamp?: unknown;
  message?: {
    role?: unknown;
    model?: unknown;
    provider?: unknown;
    timestamp?: unknown;
    usage?: PiUsagePayload;
  };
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

export class PiReader {
  private readonly sessionsDir: string;
  private readonly pathCache = new Map<string, string>();
  private readonly cache = new FingerprintCache<ProviderReadResult>(64);

  constructor(sessionsDir?: string) {
    this.sessionsDir = sessionsDir ?? join(homedir(), ".pi", "agent", "sessions");
  }

  read(sessionId: string | null, nativePath?: string | null): ProviderReadResult | null {
    const filePath = this.locateSessionFile(sessionId, nativePath);
    if (!filePath) return null;

    const fp = statFingerprint(filePath);
    if (!fp) return null;

    const cached = this.cache.get(filePath, fp);
    if (cached) return cached;

    try {
      const content = readFileSync(filePath, "utf8");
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

    const suffix = `_${sessionId}.jsonl`;
    const exact = `${sessionId}.jsonl`;

    try {
      const projectDirs = readdirSync(this.sessionsDir, { withFileTypes: true });
      for (const dir of projectDirs) {
        if (!dir.isDirectory()) continue;
        const subDir = join(this.sessionsDir, dir.name);
        let files;
        try {
          files = readdirSync(subDir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const file of files) {
          if (!file.isFile()) continue;
          if (file.name.endsWith(suffix) || file.name === exact) {
            const safePath = resolveSafePath(join(subDir, file.name), this.sessionsDir);
            if (safePath && statFingerprint(safePath)) {
              this.pathCache.set(sessionId, safePath);
              if (this.pathCache.size > MAX_PATH_CACHE_ENTRIES) {
                const oldest = this.pathCache.keys().next().value;
                if (oldest !== undefined) this.pathCache.delete(oldest);
              }
              return safePath;
            }
          }
        }
      }
    } catch {
      return null;
    }

    return null;
  }

  private parseJsonl(content: string): ProviderReadResult {
    const lines = content.split(/\r?\n/);
    let currentTurn = 0;
    let stepCounter = 0;
    let lastEventTsMs: number | null = null;
    let lastNonAssistantTsMs: number | null = null;

    const tsByEntryId = new Map<string, number>();
    const steps: StepSpeed[] = [];

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]?.trim();
      if (!line) continue;

      let entry: PiJsonlEntry;
      try {
        entry = JSON.parse(line) as PiJsonlEntry;
      } catch {
        continue;
      }

      const entryTsMs = parseTimestampMs(entry.timestamp);
      const entryId = typeof entry.id === "string" ? entry.id : null;
      if (entryId && entryTsMs !== null) {
        tsByEntryId.set(entryId, entryTsMs);
      }

      if (entry.type !== "message" || !entry.message) {
        if (entryTsMs !== null) lastEventTsMs = entryTsMs;
        continue;
      }

      const role = entry.message.role;
      if (role === "user") {
        currentTurn += 1;
        if (entryTsMs !== null) {
          lastEventTsMs = entryTsMs;
          lastNonAssistantTsMs = entryTsMs;
        }
        continue;
      }

      if (role !== "assistant") {
        if (entryTsMs !== null) {
          lastEventTsMs = entryTsMs;
          lastNonAssistantTsMs = entryTsMs;
        }
        continue;
      }

      const usage = entry.message.usage;
      const rawOutput = asNonNegNumber(usage?.output);
      const reasoningTokens = asOptionalNonNegNumber(usage?.reasoning);
      // Pi's usage.output already includes usage.reasoning (verified against totalTokens = input + output).
      const outputTokens =
        rawOutput > 0 ? rawOutput : reasoningTokens !== null && reasoningTokens > 0 ? reasoningTokens : 0;

      if (outputTokens > 0) {
        stepCounter += 1;
        const msgStartTsMs = parseTimestampMs(entry.message.timestamp);
        const parentTsMs =
          typeof entry.parentId === "string" ? (tsByEntryId.get(entry.parentId) ?? null) : null;
        const completedAtMs = entryTsMs ?? msgStartTsMs;

        let startedAtMs: number | null = null;
        if (msgStartTsMs !== null && completedAtMs !== null && completedAtMs > msgStartTsMs) {
          startedAtMs = msgStartTsMs;
        } else if (parentTsMs !== null && completedAtMs !== null && completedAtMs > parentTsMs) {
          startedAtMs = parentTsMs;
        } else if (
          lastEventTsMs !== null &&
          completedAtMs !== null &&
          completedAtMs > lastEventTsMs
        ) {
          startedAtMs = lastEventTsMs;
        } else {
          startedAtMs = msgStartTsMs ?? parentTsMs ?? lastEventTsMs;
        }

        const durationMs =
          startedAtMs !== null &&
          completedAtMs !== null &&
          completedAtMs > startedAtMs &&
          completedAtMs - startedAtMs <= MAX_REASONABLE_STEP_DURATION_MS
            ? completedAtMs - startedAtMs
            : null;

        const model =
          typeof entry.message.model === "string" && entry.message.model.trim()
            ? entry.message.model.trim()
            : null;

        steps.push(
          buildStepSpeed({
            id: entryId ?? `pi-${stepCounter}`,
            stepIndex: stepCounter,
            turnNumber: Math.max(1, currentTurn),
            model,
            startedAtMs,
            completedAtMs,
            ttftMs: null,
            streamMs: durationMs,
            outputTokens,
            reasoningTokens,
            inputTokens: asNonNegNumber(usage?.input),
            cachedTokens: asNonNegNumber(usage?.cacheRead),
            cacheWriteTokens: asNonNegNumber(usage?.cacheWrite),
          }),
        );
      }

      if (entryTsMs !== null) {
        lastEventTsMs = entryTsMs;
      }
    }

    const latestCompletedMs = steps.length > 0 ? steps[steps.length - 1]?.completedAtMs ?? null : null;
    const activeStepStartedAtMs =
      lastNonAssistantTsMs !== null &&
      (latestCompletedMs === null || lastNonAssistantTsMs > latestCompletedMs)
        ? Math.round(lastNonAssistantTsMs)
        : null;

    const turnCount = Math.max(
      currentTurn,
      steps.reduce((max, s) => Math.max(max, s.turnNumber), 0),
    );

    return {
      steps,
      turnCount,
      hasExactTtft: false,
      activeStepStartedAtMs,
    };
  }
}
