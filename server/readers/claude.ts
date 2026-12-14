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

interface ClaudeUsagePayload {
  input_tokens?: unknown;
  output_tokens?: unknown;
  cache_read_input_tokens?: unknown;
  cache_creation_input_tokens?: unknown;
  thinking_tokens?: unknown;
  output_tokens_details?: {
    thinking_tokens?: unknown;
    reasoning_tokens?: unknown;
  };
}

interface ClaudeJsonlEntry {
  type?: unknown;
  uuid?: unknown;
  timestamp?: unknown;
  isMeta?: unknown;
  isApiErrorMessage?: unknown;
  message?: {
    id?: unknown;
    role?: unknown;
    model?: unknown;
    content?: unknown;
    usage?: ClaudeUsagePayload;
  };
}

interface ClaudeAccumulatedMessage {
  id: string;
  order: number;
  turnNumber: number;
  model: string | null;
  prevEventTsMs: number | null;
  firstChunkTsMs: number | null;
  lastChunkTsMs: number | null;
  outputTokens: number;
  reasoningTokens: number | null;
  inputTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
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

function isUserPromptTurn(entry: ClaudeJsonlEntry): boolean {
  if (entry.type !== "user" || entry.isMeta === true) return false;
  const content = entry.message?.content;
  if (typeof content === "string") {
    return content.trim().length > 0;
  }
  if (Array.isArray(content)) {
    if (content.length === 0) return false;
    const allToolResults = content.every(
      (block) =>
        typeof block === "object" &&
        block !== null &&
        (block as { type?: unknown }).type === "tool_result",
    );
    return !allToolResults;
  }
  return true;
}

function encodeCwdProjectName(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9-]/g, "-");
}

export class ClaudeReader {
  private readonly projectsDir: string;
  private readonly pathCache = new Map<string, string>();
  private readonly cache = new FingerprintCache<ProviderReadResult>(64);

  constructor(projectsDir?: string) {
    this.projectsDir = projectsDir ?? join(homedir(), ".claude", "projects");
  }

  read(sessionId: string | null, cwd?: string | null, nativePath?: string | null): ProviderReadResult | null {
    const filePath = this.locateSessionFile(sessionId, cwd, nativePath);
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
    cwd?: string | null,
    nativePath?: string | null,
  ): string | null {
    if (nativePath) {
      const safeNative = resolveSafePath(nativePath, this.projectsDir);
      if (safeNative && statFingerprint(safeNative)) {
        return safeNative;
      }
    }

    if (!sessionId || !SAFE_SESSION_ID_PATTERN.test(sessionId)) return null;

    const cachedPath = this.pathCache.get(sessionId);
    if (cachedPath && statFingerprint(cachedPath)) {
      return cachedPath;
    }

    const fileName = `${sessionId}.jsonl`;

    if (cwd) {
      const encoded = encodeCwdProjectName(cwd);
      const directCandidate = join(this.projectsDir, encoded, fileName);
      const safeDirect = resolveSafePath(directCandidate, this.projectsDir);
      if (safeDirect && statFingerprint(safeDirect)) {
        this.rememberPath(sessionId, safeDirect);
        return safeDirect;
      }
    }

    try {
      const entries = readdirSync(this.projectsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const candidate = join(this.projectsDir, entry.name, fileName);
        const safePath = resolveSafePath(candidate, this.projectsDir);
        if (safePath && statFingerprint(safePath)) {
          this.rememberPath(sessionId, safePath);
          return safePath;
        }
      }
    } catch {
      return null;
    }

    return null;
  }

  private rememberPath(sessionId: string, filePath: string): void {
    this.pathCache.set(sessionId, filePath);
    if (this.pathCache.size > MAX_PATH_CACHE_ENTRIES) {
      const oldest = this.pathCache.keys().next().value;
      if (oldest !== undefined) this.pathCache.delete(oldest);
    }
  }

  private parseJsonl(content: string): ProviderReadResult {
    const lines = content.split(/\r?\n/);
    let currentTurn = 0;
    let lastEventTsMs: number | null = null;
    let lastUserOrToolTsMs: number | null = null;
    let orderCounter = 0;

    const byMessageId = new Map<string, ClaudeAccumulatedMessage>();

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]?.trim();
      if (!line) continue;

      let entry: ClaudeJsonlEntry;
      try {
        entry = JSON.parse(line) as ClaudeJsonlEntry;
      } catch {
        continue;
      }

      const tsMs = parseTimestampMs(entry.timestamp);

      if (entry.type === "user") {
        if (isUserPromptTurn(entry)) {
          currentTurn += 1;
        }
        if (tsMs !== null) {
          lastEventTsMs = tsMs;
          lastUserOrToolTsMs = tsMs;
        }
        continue;
      }

      const isAssistant =
        entry.type === "assistant" || entry.message?.role === "assistant";
      if (!isAssistant) {
        if (tsMs !== null) lastEventTsMs = tsMs;
        continue;
      }

      if (entry.isApiErrorMessage === true || entry.message?.model === "<synthetic>") {
        if (tsMs !== null) lastEventTsMs = tsMs;
        continue;
      }

      const usage = entry.message?.usage;
      const msgId =
        typeof entry.message?.id === "string" && entry.message.id.trim()
          ? entry.message.id.trim()
          : typeof entry.uuid === "string" && entry.uuid.trim()
            ? entry.uuid.trim()
            : `claude-line-${i}`;

      const model =
        typeof entry.message?.model === "string" && entry.message.model.trim()
          ? entry.message.model.trim()
          : null;

      const outputTokens = asNonNegNumber(usage?.output_tokens);
      const thinkingTokens =
        asOptionalNonNegNumber(usage?.output_tokens_details?.thinking_tokens) ??
        asOptionalNonNegNumber(usage?.output_tokens_details?.reasoning_tokens) ??
        asOptionalNonNegNumber(usage?.thinking_tokens);
      const inputTokens = asNonNegNumber(usage?.input_tokens);
      const cachedTokens = asNonNegNumber(usage?.cache_read_input_tokens);
      const cacheWriteTokens = asNonNegNumber(usage?.cache_creation_input_tokens);

      const existing = byMessageId.get(msgId);
      if (!existing) {
        orderCounter += 1;
        byMessageId.set(msgId, {
          id: msgId,
          order: orderCounter,
          turnNumber: Math.max(1, currentTurn),
          model,
          prevEventTsMs: lastEventTsMs,
          firstChunkTsMs: tsMs,
          lastChunkTsMs: tsMs,
          outputTokens,
          reasoningTokens: thinkingTokens,
          inputTokens,
          cachedTokens,
          cacheWriteTokens,
        });
      } else {
        if (model && !existing.model) existing.model = model;
        if (tsMs !== null) {
          existing.firstChunkTsMs =
            existing.firstChunkTsMs === null ? tsMs : Math.min(existing.firstChunkTsMs, tsMs);
          existing.lastChunkTsMs =
            existing.lastChunkTsMs === null ? tsMs : Math.max(existing.lastChunkTsMs, tsMs);
        }
        if (outputTokens >= existing.outputTokens) {
          existing.outputTokens = outputTokens;
          if (thinkingTokens !== null) existing.reasoningTokens = thinkingTokens;
          if (inputTokens > 0) existing.inputTokens = inputTokens;
          if (cachedTokens > 0) existing.cachedTokens = cachedTokens;
          if (cacheWriteTokens > 0) existing.cacheWriteTokens = cacheWriteTokens;
        } else if (thinkingTokens !== null && existing.reasoningTokens === null) {
          existing.reasoningTokens = thinkingTokens;
        }
      }

      if (tsMs !== null) {
        lastEventTsMs = tsMs;
      }
    }

    const sorted = [...byMessageId.values()].sort((a, b) => a.order - b.order);
    const steps: StepSpeed[] = [];

    for (const msg of sorted) {
      if (msg.outputTokens <= 0) continue;

      let durationMs: number | null = null;
      let startedAtMs: number | null = msg.prevEventTsMs ?? msg.firstChunkTsMs;
      const completedAtMs: number | null = msg.lastChunkTsMs ?? msg.firstChunkTsMs;

      if (
        msg.prevEventTsMs !== null &&
        completedAtMs !== null &&
        completedAtMs > msg.prevEventTsMs &&
        completedAtMs - msg.prevEventTsMs <= MAX_REASONABLE_STEP_DURATION_MS
      ) {
        durationMs = completedAtMs - msg.prevEventTsMs;
        startedAtMs = msg.prevEventTsMs;
      } else if (
        msg.firstChunkTsMs !== null &&
        msg.lastChunkTsMs !== null &&
        msg.lastChunkTsMs > msg.firstChunkTsMs &&
        msg.lastChunkTsMs - msg.firstChunkTsMs <= MAX_REASONABLE_STEP_DURATION_MS
      ) {
        durationMs = msg.lastChunkTsMs - msg.firstChunkTsMs;
        startedAtMs = msg.firstChunkTsMs;
      }

      steps.push(
        buildStepSpeed({
          id: msg.id,
          stepIndex: msg.order,
          turnNumber: msg.turnNumber,
          model: msg.model,
          startedAtMs,
          completedAtMs,
          ttftMs: null,
          streamMs: durationMs,
          outputTokens: msg.outputTokens,
          reasoningTokens: msg.reasoningTokens,
          inputTokens: msg.inputTokens,
          cachedTokens: msg.cachedTokens,
          cacheWriteTokens: msg.cacheWriteTokens,
        }),
      );
    }

    const latestCompletedMs = steps.length > 0 ? steps[steps.length - 1]?.completedAtMs ?? null : null;
    const activeStepStartedAtMs =
      lastUserOrToolTsMs !== null &&
      (latestCompletedMs === null || lastUserOrToolTsMs > latestCompletedMs)
        ? Math.round(lastUserOrToolTsMs)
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
