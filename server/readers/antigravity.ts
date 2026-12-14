import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { StepSpeed } from "../../shared/contracts";
import { buildStepSpeed, type RawStepMetric } from "../../shared/metrics";
import { compositeFingerprint, FingerprintCache, resolveSafePath } from "../fingerprint";
import {
  decodeDurationOrTimestampMs,
  decodeFields,
  decodePackedVarints,
  decodeUtf8,
} from "../protobuf";
import { UUID_PATTERN } from "../session-id";

export interface ProviderReadResult {
  steps: StepSpeed[];
  turnCount: number;
  hasExactTtft: boolean;
  activeStepStartedAtMs: number | null;
}

interface ParsedUsage {
  uncachedInputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cachedTokens: number;
  reasoningTokens: number | null;
  responseId: string | null;
  completeness: number;
}

interface StepRecord {
  stepIndex: number;
  turnNumber: number;
  status: number;
  startedAtMs: number | null;
  firstAtMs: number | null;
  completedAtMs: number | null;
  ttftMs: number | null;
  streamMs: number | null;
  usage: ParsedUsage | null;
}

interface GenMetadataRecord {
  gmIndex: number;
  stepIndices: number[];
  model: string | null;
  ttftMs: number | null;
  streamMs: number | null;
  usage: ParsedUsage | null;
}

interface MergedRecord {
  id: string;
  stepIndex: number;
  turnNumber: number;
  model: string | null;
  startedAtMs: number | null;
  completedAtMs: number | null;
  ttftMs: number | null;
  streamMs: number | null;
  usage: ParsedUsage;
  score: number;
}

function parseUsage(buf: Uint8Array): ParsedUsage {
  const fields = decodeFields(buf);
  let uncachedInputTokens = 0;
  let outputTokens = 0;
  let cacheWriteTokens = 0;
  let cachedTokens = 0;
  let reasoningTokens: number | null = null;
  let nonReasoningOutputTokens: number | null = null;
  let responseId: string | null = null;
  let fallbackId7: string | null = null;
  let fallbackId12: string | null = null;
  let completeness = 0;

  for (const f of fields) {
    if (f.wireType === 0 && f.varint !== undefined) {
      const n = Number(f.varint);
      if (f.field === 2) {
        uncachedInputTokens = n;
        if (n > 0) completeness += 1;
      } else if (f.field === 3) {
        outputTokens = n;
        if (n > 0) completeness += 3;
      } else if (f.field === 4) {
        cacheWriteTokens = n;
        if (n > 0) completeness += 1;
      } else if (f.field === 5) {
        cachedTokens = n;
        if (n > 0) completeness += 1;
      } else if (f.field === 9) {
        reasoningTokens = n;
        completeness += 1;
      } else if (f.field === 10) {
        nonReasoningOutputTokens = n;
        completeness += 1;
      }
    } else if (f.wireType === 2 && f.bytes) {
      if (f.field === 11) {
        const s = decodeUtf8(f.bytes).trim();
        if (s) {
          responseId = s;
          completeness += 2;
        }
      } else if (f.field === 7 && !fallbackId7) {
        fallbackId7 = decodeUtf8(f.bytes).trim() || null;
      } else if (f.field === 12 && !fallbackId12) {
        fallbackId12 = decodeUtf8(f.bytes).trim() || null;
      }
    }
  }

  if (outputTokens <= 0 && (reasoningTokens !== null || nonReasoningOutputTokens !== null)) {
    outputTokens = Math.max(0, (reasoningTokens ?? 0) + (nonReasoningOutputTokens ?? 0));
    if (outputTokens > 0) completeness += 2;
  }

  if (!responseId) {
    responseId = fallbackId7 ?? fallbackId12;
  }

  return {
    uncachedInputTokens: Math.max(0, uncachedInputTokens),
    outputTokens: Math.max(0, outputTokens),
    cacheWriteTokens: Math.max(0, cacheWriteTokens),
    cachedTokens: Math.max(0, cachedTokens),
    reasoningTokens: reasoningTokens !== null ? Math.max(0, reasoningTokens) : null,
    responseId,
    completeness,
  };
}

function parseStepMetadata(
  stepIndex: number,
  turnNumber: number,
  status: number,
  buf: Uint8Array,
): StepRecord {
  const fields = decodeFields(buf);
  let startedAtMs: number | null = null;
  let firstAtMs: number | null = null;
  let completedAtMs: number | null = null;
  let usage: ParsedUsage | null = null;

  for (const f of fields) {
    if (f.wireType !== 2 || !f.bytes) continue;
    if (f.field === 1) {
      startedAtMs = decodeDurationOrTimestampMs(f.bytes);
    } else if (f.field === 6) {
      firstAtMs = decodeDurationOrTimestampMs(f.bytes);
    } else if (f.field === 7) {
      completedAtMs = decodeDurationOrTimestampMs(f.bytes);
    } else if (f.field === 9) {
      const candidate = parseUsage(f.bytes);
      if (!usage || candidate.completeness >= usage.completeness) {
        usage = candidate;
      }
    }
  }

  const ttftMs =
    startedAtMs !== null && firstAtMs !== null && firstAtMs >= startedAtMs
      ? firstAtMs - startedAtMs
      : null;
  const streamMs =
    firstAtMs !== null && completedAtMs !== null && completedAtMs >= firstAtMs
      ? completedAtMs - firstAtMs
      : null;

  return {
    stepIndex,
    turnNumber,
    status,
    startedAtMs,
    firstAtMs,
    completedAtMs,
    ttftMs,
    streamMs,
    usage,
  };
}

function parseGenMetadataRow(gmIndex: number, buf: Uint8Array): GenMetadataRecord | null {
  const fields = decodeFields(buf);
  const stepIndices: number[] = [];
  let chatMetaBytes: Uint8Array | null = null;

  for (const f of fields) {
    if (f.field === 1 && f.wireType === 2 && f.bytes) {
      chatMetaBytes = f.bytes;
    } else if (f.field === 2) {
      if (f.wireType === 0 && f.varint !== undefined) {
        stepIndices.push(Number(f.varint));
      } else if (f.wireType === 2 && f.bytes) {
        stepIndices.push(...decodePackedVarints(f.bytes));
      }
    }
  }

  if (!chatMetaBytes) return null;

  const subFields = decodeFields(chatMetaBytes);
  let usage: ParsedUsage | null = null;
  let ttftMs: number | null = null;
  let streamMs: number | null = null;
  let model: string | null = null;

  for (const sf of subFields) {
    if (sf.wireType !== 2 || !sf.bytes) continue;
    if (sf.field === 4) {
      const candidate = parseUsage(sf.bytes);
      if (!usage || candidate.completeness >= usage.completeness) {
        usage = candidate;
      }
    } else if (sf.field === 11) {
      ttftMs = decodeDurationOrTimestampMs(sf.bytes);
    } else if (sf.field === 12) {
      streamMs = decodeDurationOrTimestampMs(sf.bytes);
    } else if (sf.field === 19) {
      const decoded = decodeUtf8(sf.bytes).trim();
      if (decoded) model = decoded;
    }
  }

  return {
    gmIndex,
    stepIndices,
    model,
    ttftMs,
    streamMs,
    usage,
  };
}

function isSqliteBusyError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: unknown; errstr?: unknown; message?: unknown };
  const text = `${String(err.code ?? "")} ${String(err.errstr ?? "")} ${String(err.message ?? "")}`;
  return /SQLITE_BUSY|SQLITE_LOCKED|database is locked|database table is locked/i.test(text);
}

function scoreMergedRecord(record: Omit<MergedRecord, "score">): number {
  let score = record.usage.completeness;
  if (record.ttftMs !== null) score += 2;
  if (record.streamMs !== null) score += 2;
  if (record.model) score += 1;
  if (record.startedAtMs !== null) score += 1;
  if (record.completedAtMs !== null) score += 1;
  return score;
}

export class AntigravityReader {
  private readonly conversationsDir: string;
  private readonly cache = new FingerprintCache<ProviderReadResult>(64);

  constructor(conversationsDir?: string) {
    this.conversationsDir =
      conversationsDir ?? join(homedir(), ".gemini", "antigravity-cli", "conversations");
  }

  read(uuid: string): ProviderReadResult | null {
    if (!UUID_PATTERN.test(uuid)) return null;

    const candidatePath = join(this.conversationsDir, `${uuid}.db`);
    const safeDbPath = resolveSafePath(candidatePath, this.conversationsDir);
    if (!safeDbPath) return null;

    const fp = compositeFingerprint([safeDbPath, `${safeDbPath}-wal`]);
    if (!fp) return null;

    const cached = this.cache.get(safeDbPath, fp);
    if (cached) return cached;

    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(safeDbPath, { readOnly: true, timeout: 1000 });
      const result = this.queryAndParse(db);
      this.cache.set(safeDbPath, fp, result);
      return result;
    } catch (error) {
      if (isSqliteBusyError(error)) {
        return this.cache.getStale(safeDbPath) ?? null;
      }
      return this.cache.getStale(safeDbPath) ?? null;
    } finally {
      try {
        db?.close();
      } catch {
        // Ignore close errors on read-only handle
      }
    }
  }

  clear(): void {
    this.cache.clear();
  }

  private queryAndParse(db: DatabaseSync): ProviderReadResult {
    const stepRows = db
      .prepare(
        "SELECT idx, step_type, status, metadata FROM steps WHERE step_type IN (14, 15) ORDER BY idx ASC",
      )
      .all() as Array<{
      idx: number;
      step_type: number;
      status: number;
      metadata: Uint8Array | null;
    }>;

    let currentTurn = 0;
    const turnBoundaries: Array<{ idx: number; turnNumber: number }> = [];
    const plannerSteps: StepRecord[] = [];
    const plannerByStepIdx = new Map<number, StepRecord>();

    for (const row of stepRows) {
      if (row.step_type === 14) {
        currentTurn += 1;
        turnBoundaries.push({ idx: row.idx, turnNumber: currentTurn });
      } else if (row.step_type === 15) {
        const turnNum = Math.max(1, currentTurn);
        if (row.metadata instanceof Uint8Array && row.metadata.length > 0) {
          const parsed = parseStepMetadata(row.idx, turnNum, row.status, row.metadata);
          plannerSteps.push(parsed);
          plannerByStepIdx.set(row.idx, parsed);
        }
      }
    }

    const resolveTurnForStepIdx = (stepIdx: number): number => {
      const direct = plannerByStepIdx.get(stepIdx);
      if (direct) return direct.turnNumber;
      let resolved = 1;
      for (const boundary of turnBoundaries) {
        if (boundary.idx <= stepIdx) {
          resolved = boundary.turnNumber;
        } else {
          break;
        }
      }
      return resolved;
    };

    const genRecords: GenMetadataRecord[] = [];
    try {
      const gmRows = db
        .prepare("SELECT idx, data FROM gen_metadata ORDER BY idx ASC")
        .all() as Array<{ idx: number; data: Uint8Array | null }>;
      for (const row of gmRows) {
        if (row.data instanceof Uint8Array && row.data.length > 0) {
          const parsed = parseGenMetadataRow(row.idx, row.data);
          if (parsed) genRecords.push(parsed);
        }
      }
    } catch {
      // Older DB schemas may omit gen_metadata; fall back to steps table alone
    }

    const mergedByKey = new Map<string, MergedRecord>();

    const upsertMerged = (key: string, incoming: Omit<MergedRecord, "score">) => {
      const existing = mergedByKey.get(key);
      if (!existing) {
        mergedByKey.set(key, { ...incoming, score: scoreMergedRecord(incoming) });
        return;
      }

      const incomingScore = scoreMergedRecord(incoming);
      const preferIncomingUsage =
        incoming.usage.completeness > existing.usage.completeness ||
        (incoming.usage.completeness === existing.usage.completeness &&
          incoming.usage.outputTokens > existing.usage.outputTokens);

      const mergedUsage = preferIncomingUsage ? incoming.usage : existing.usage;
      const combined: Omit<MergedRecord, "score"> = {
        id: existing.id,
        stepIndex: Math.min(existing.stepIndex, incoming.stepIndex),
        turnNumber: existing.turnNumber || incoming.turnNumber,
        model: incoming.model ?? existing.model,
        startedAtMs: existing.startedAtMs ?? incoming.startedAtMs,
        completedAtMs: existing.completedAtMs ?? incoming.completedAtMs,
        ttftMs: incoming.ttftMs ?? existing.ttftMs,
        streamMs: incoming.streamMs ?? existing.streamMs,
        usage: {
          ...mergedUsage,
          reasoningTokens:
            mergedUsage.reasoningTokens ??
            (preferIncomingUsage ? existing.usage.reasoningTokens : incoming.usage.reasoningTokens),
          cacheWriteTokens: Math.max(
            existing.usage.cacheWriteTokens,
            incoming.usage.cacheWriteTokens,
          ),
          cachedTokens: Math.max(existing.usage.cachedTokens, incoming.usage.cachedTokens),
        },
      };

      const combinedScore = Math.max(existing.score, incomingScore, scoreMergedRecord(combined));
      mergedByKey.set(key, { ...combined, score: combinedScore });
    };

    // Track step indices that have a matching completed step
    const completedResponseIds = new Set<string>();

    for (const step of plannerSteps) {
      if (!step.usage || step.usage.outputTokens <= 0) continue;
      const key = step.usage.responseId
        ? `resp:${step.usage.responseId}`
        : `step:${step.stepIndex}`;
      if (step.usage.responseId && step.completedAtMs !== null) {
        completedResponseIds.add(step.usage.responseId);
      }
      upsertMerged(key, {
        id: step.usage.responseId ?? `step-${step.stepIndex}`,
        stepIndex: step.stepIndex,
        turnNumber: step.turnNumber,
        model: null,
        startedAtMs: step.startedAtMs,
        completedAtMs: step.completedAtMs,
        ttftMs: step.ttftMs,
        streamMs: step.streamMs,
        usage: step.usage,
      });
    }

    for (const gm of genRecords) {
      if (!gm.usage || gm.usage.outputTokens <= 0) continue;

      let matchedStep: StepRecord | undefined;
      for (const idx of gm.stepIndices) {
        const found = plannerByStepIdx.get(idx);
        if (found) {
          matchedStep = found;
          break;
        }
      }

      const stepIndex =
        matchedStep?.stepIndex ??
        (gm.stepIndices.length > 0 ? Math.min(...gm.stepIndices) : gm.gmIndex);
      const turnNumber = matchedStep?.turnNumber ?? resolveTurnForStepIdx(stepIndex);

      const key = gm.usage.responseId
        ? `resp:${gm.usage.responseId}`
        : matchedStep?.usage?.responseId
          ? `resp:${matchedStep.usage.responseId}`
          : `step:${stepIndex}`;

      if (matchedStep && key.startsWith("resp:")) {
        const legacyStepKey = `step:${matchedStep.stepIndex}`;
        const legacyEntry = mergedByKey.get(legacyStepKey);
        if (legacyEntry) {
          mergedByKey.delete(legacyStepKey);
          const { score: _ignored, ...legacyData } = legacyEntry;
          upsertMerged(key, legacyData);
        }
      }

      if (gm.usage.responseId) {
        completedResponseIds.add(gm.usage.responseId);
      }

      upsertMerged(key, {
        id: gm.usage.responseId ?? `gm-${gm.gmIndex}`,
        stepIndex,
        turnNumber,
        model: gm.model,
        startedAtMs: matchedStep?.startedAtMs ?? null,
        completedAtMs: matchedStep?.completedAtMs ?? null,
        ttftMs: gm.ttftMs ?? matchedStep?.ttftMs ?? null,
        streamMs: gm.streamMs ?? matchedStep?.streamMs ?? null,
        usage: gm.usage,
      });
    }

    const sortedMerged = [...mergedByKey.values()].sort((a, b) => {
      if (a.stepIndex !== b.stepIndex) return a.stepIndex - b.stepIndex;
      return (a.completedAtMs ?? 0) - (b.completedAtMs ?? 0);
    });

    const steps: StepSpeed[] = sortedMerged.map((item) => {
      const raw: RawStepMetric = {
        id: item.id,
        stepIndex: item.stepIndex,
        turnNumber: item.turnNumber,
        model: item.model,
        startedAtMs: item.startedAtMs,
        completedAtMs: item.completedAtMs,
        ttftMs: item.ttftMs,
        streamMs: item.streamMs,
        outputTokens: item.usage.outputTokens,
        reasoningTokens: item.usage.reasoningTokens,
        inputTokens: item.usage.uncachedInputTokens,
        cachedTokens: item.usage.cachedTokens,
        cacheWriteTokens: item.usage.cacheWriteTokens,
      };
      return buildStepSpeed(raw);
    });

    // Check if the latest planner step is still in progress
    let activeStepStartedAtMs: number | null = null;
    const lastPlanner = plannerSteps[plannerSteps.length - 1];
    if (lastPlanner && lastPlanner.startedAtMs !== null) {
      const respId = lastPlanner.usage?.responseId ?? null;
      const isDone =
        lastPlanner.completedAtMs !== null ||
        (respId !== null && completedResponseIds.has(respId));
      if (!isDone) {
        activeStepStartedAtMs = Math.round(lastPlanner.startedAtMs);
      }
    }

    const hasExactTtft = steps.some((s) => s.ttftMs !== null && s.streamMs !== null);
    const turnCount = Math.max(
      currentTurn,
      steps.reduce((max, s) => Math.max(max, s.turnNumber), 0),
    );

    return {
      steps,
      turnCount,
      hasExactTtft,
      activeStepStartedAtMs,
    };
  }
}
