import { useAgent, useRpc, useSettings } from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEFAULT_TOKEN_SPEED_SETTINGS,
  speedReadRpc,
  tokenSpeedSettings,
  type SpeedReadOutput,
  type TokenSpeedSettings,
} from "../shared/contracts";

interface AgentWatchSlice {
  status: PluginAgentSnapshot["status"];
  updatedAt: string;
  lastActivityAt: string;
}

function selectAgentWatch(agent: PluginAgentSnapshot): AgentWatchSlice {
  return {
    status: agent.status,
    updatedAt: agent.updatedAt,
    lastActivityAt: agent.lastActivityAt,
  };
}

function agentWatchEquals(
  left: AgentWatchSlice | null,
  right: AgentWatchSlice | null,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.status === right.status &&
    left.updatedAt === right.updatedAt &&
    left.lastActivityAt === right.lastActivityAt
  );
}

export function useTokenSpeedSettings() {
  const settings = useSettings(tokenSpeedSettings);
  const values: TokenSpeedSettings =
    settings.status === "ready" ? settings.values : DEFAULT_TOKEN_SPEED_SETTINGS;
  const readyRevision = settings.status === "ready" ? settings.revision : null;
  const saveFn = settings.save;

  const update = useCallback(
    async (patch: Partial<TokenSpeedSettings>): Promise<boolean> => {
      if (readyRevision === null) return false;
      const next: TokenSpeedSettings = {
        ...values,
        ...patch,
      };
      return saveFn(next, readyRevision);
    },
    [readyRevision, saveFn, values],
  );

  return {
    state: settings,
    values,
    canSave: readyRevision !== null && !settings.saving,
    saving: settings.saving,
    saveError: settings.saveError,
    update,
  };
}

export interface SpeedDataHookResult {
  data: SpeedReadOutput | undefined;
  isLoading: boolean;
  isError: boolean;
  isRunning: boolean;
  elapsedMs: number | null;
  refetch: () => void;
}

export function useSpeedData(
  hostId: string,
  agentId: string,
  showLiveTimer: boolean,
): SpeedDataHookResult {
  const agentSlice = useAgent(agentId, selectAgentWatch, agentWatchEquals);
  const readSpeed = useRpc(speedReadRpc);

  const isRunning =
    agentSlice?.status === "running" || agentSlice?.status === "initializing";

  const hasAgentId = typeof agentId === "string" && agentId.trim().length > 0;

  const query = useQuery<SpeedReadOutput>({
    queryKey: ["token-speed", hostId, agentId],
    queryFn: () => readSpeed({ agentId }),
    enabled: hasAgentId,
    refetchInterval: hasAgentId && isRunning ? 1000 : false,
    refetchIntervalInBackground: false,
    staleTime: 400,
    retry: 1,
  });

  // Immediately refetch once when status / updatedAt / lastActivityAt changes (especially when going idle)
  const activitySignature = agentSlice
    ? `${agentSlice.status}|${agentSlice.updatedAt}|${agentSlice.lastActivityAt}`
    : "";
  const prevSignatureRef = useRef<string | null>(null);
  const refetchRef = useRef(query.refetch);
  refetchRef.current = query.refetch;

  useEffect(() => {
    if (!hasAgentId) return;
    if (prevSignatureRef.current === null) {
      prevSignatureRef.current = activitySignature;
      return;
    }
    if (activitySignature && activitySignature !== prevSignatureRef.current) {
      prevSignatureRef.current = activitySignature;
      void refetchRef.current();
    }
  }, [activitySignature, hasAgentId]);

  // 500ms live step elapsed timer while running
  const localRunStartRef = useRef<number | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!isRunning) {
      localRunStartRef.current = null;
      return;
    }
    if (localRunStartRef.current === null) {
      localRunStartRef.current = Date.now();
    }
    if (!showLiveTimer) return;

    setNowMs(Date.now());
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 500);
    return () => clearInterval(timer);
  }, [isRunning, showLiveTimer]);

  let elapsedMs: number | null = null;
  if (isRunning && showLiveTimer) {
    const serverStart = query.data?.activeStepStartedAtMs ?? null;
    const anchor =
      serverStart !== null && serverStart <= nowMs + 1000
        ? serverStart
        : localRunStartRef.current;
    if (anchor !== null) {
      elapsedMs = Math.max(0, nowMs - anchor);
    }
  }

  const triggerRefetch = useCallback(() => {
    void refetchRef.current();
  }, []);

  return {
    data: query.data,
    isLoading: query.isLoading,
    isError: query.isError,
    isRunning,
    elapsedMs,
    refetch: triggerRefetch,
  };
}
