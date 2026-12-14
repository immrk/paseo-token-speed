import { isAbsolute } from "node:path";

export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const SAFE_SESSION_ID_PATTERN = /^[A-Za-z0-9._-]{4,128}$/;

export interface AgentSessionHints {
  provider?: string | null;
  cwd?: string | null;
  createdAt?: string | null;
  persistence?: {
    provider?: string | null;
    sessionId?: string | null;
    nativeHandle?: string | null;
    metadata?: Record<string, unknown> | null;
  } | null;
  runtimeInfo?: {
    provider?: string | null;
    sessionId?: string | null;
    model?: string | null;
  } | null;
}

export interface ResolvedSessionIdentifiers {
  provider: string | null;
  uuid: string | null;
  sessionId: string | null;
  nativePath: string | null;
}

function extractFromString(raw: string): {
  sessionId: string | null;
  uuid: string | null;
  nativePath: string | null;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { sessionId: null, uuid: null, nativePath: null };

  // Handle plugin:{"version":1,"data":{"sessionId":"..."}}
  if (trimmed.startsWith("plugin:")) {
    const jsonPart = trimmed.slice("plugin:".length).trim();
    try {
      const parsed = JSON.parse(jsonPart) as {
        data?: Record<string, unknown>;
        sessionId?: unknown;
        conversationId?: unknown;
      };
      const candidates = [
        parsed.data?.sessionId,
        parsed.data?.conversationId,
        parsed.data?.threadId,
        parsed.data?.id,
        parsed.sessionId,
        parsed.conversationId,
      ];
      const pathCandidate =
        typeof parsed.data?.sessionPath === "string"
          ? parsed.data.sessionPath
          : typeof parsed.data?.path === "string"
            ? parsed.data.path
            : null;
      for (const candidate of candidates) {
        if (typeof candidate === "string") {
          const inner = extractFromString(candidate);
          if (inner.uuid || inner.sessionId || inner.nativePath) {
            return {
              sessionId: inner.sessionId,
              uuid: inner.uuid,
              nativePath:
                inner.nativePath ?? (pathCandidate && isAbsolute(pathCandidate) ? pathCandidate : null),
            };
          }
        }
      }
      if (pathCandidate && isAbsolute(pathCandidate)) {
        return { sessionId: null, uuid: null, nativePath: pathCandidate };
      }
    } catch {
      // Fall through to plain regex extraction
    }
  }

  // Handle JSON object without plugin: prefix
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const nested = (parsed.data as Record<string, unknown> | undefined) ?? parsed;
      for (const key of ["sessionId", "conversationId", "threadId", "id"]) {
        if (typeof nested[key] === "string") {
          const inner = extractFromString(nested[key] as string);
          if (inner.uuid || inner.sessionId) return inner;
        }
      }
    } catch {
      // Fall through
    }
  }

  if (isAbsolute(trimmed) && (trimmed.endsWith(".jsonl") || trimmed.endsWith(".jsonl.zst"))) {
    const uuidMatch = trimmed.match(
      /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i,
    );
    return {
      sessionId: uuidMatch ? uuidMatch[1] : null,
      uuid: uuidMatch ? uuidMatch[1] : null,
      nativePath: trimmed,
    };
  }

  if (UUID_PATTERN.test(trimmed)) {
    return { sessionId: trimmed, uuid: trimmed, nativePath: null };
  }

  if (SAFE_SESSION_ID_PATTERN.test(trimmed)) {
    return { sessionId: trimmed, uuid: null, nativePath: null };
  }

  return { sessionId: null, uuid: null, nativePath: null };
}

export function normalizeProviderName(provider: string | null | undefined): string | null {
  if (!provider) return null;
  const trimmed = provider.trim().toLowerCase();
  if (!trimmed) return null;
  const head = trimmed.split("/")[0] ?? trimmed;
  if (head === "antigravity" || head === "agy") return "antigravity";
  if (head === "claude" || head === "claude-code" || head === "ccdt") return "claude";
  if (head === "codex" || head === "codex-cli") return "codex";
  if (head === "pi" || head === "omp") return "pi";
  return head;
}

export function resolveSessionIdentifiers(agent: AgentSessionHints): ResolvedSessionIdentifiers {
  const provider = normalizeProviderName(
    agent.persistence?.provider ?? agent.runtimeInfo?.provider ?? agent.provider,
  );

  const rawCandidates = [
    agent.persistence?.nativeHandle,
    agent.persistence?.sessionId,
    agent.runtimeInfo?.sessionId,
  ];

  let uuid: string | null = null;
  let sessionId: string | null = null;
  let nativePath: string | null = null;

  for (const raw of rawCandidates) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const parsed = extractFromString(raw);
    if (!uuid && parsed.uuid) uuid = parsed.uuid;
    if (!sessionId && parsed.sessionId) sessionId = parsed.sessionId;
    if (!nativePath && parsed.nativePath) nativePath = parsed.nativePath;
  }

  return { provider, uuid, sessionId, nativePath };
}
