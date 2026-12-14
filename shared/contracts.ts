import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const PillBasisSchema = z.enum(["latest", "turn", "session"]);
export type PillBasis = z.infer<typeof PillBasisSchema>;

export const SpeedFormulaSchema = z.enum(["decode", "overall"]);
export type SpeedFormula = z.infer<typeof SpeedFormulaSchema>;

export const SpeedDataSourceSchema = z.enum([
  "antigravity",
  "claude",
  "codex",
  "pi",
  "fallback",
  "none",
]);
export type SpeedDataSource = z.infer<typeof SpeedDataSourceSchema>;

export const StepSpeedSchema = z.object({
  id: z.string(),
  stepIndex: z.number().int(),
  turnNumber: z.number().int(),
  model: z.string().nullable(),
  startedAtMs: z.number().nullable(),
  completedAtMs: z.number().nullable(),
  ttftMs: z.number().nullable(),
  streamMs: z.number().nullable(),
  totalMs: z.number().nullable(),
  outputTokens: z.number().int().nonnegative(),
  reasoningTokens: z.number().int().nonnegative().nullable(),
  inputTokens: z.number().int().nonnegative(),
  cachedTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  decodeTokPerSec: z.number().nullable(),
  overallTokPerSec: z.number().nullable(),
});
export type StepSpeed = z.infer<typeof StepSpeedSchema>;

export const AggregateSpeedSchema = z.object({
  stepCount: z.number().int().nonnegative(),
  turnNumber: z.number().int().nullable(),
  model: z.string().nullable(),
  outputTokens: z.number().int().nonnegative(),
  reasoningTokens: z.number().int().nonnegative().nullable(),
  inputTokens: z.number().int().nonnegative(),
  cachedTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  cacheHitRate: z.number().nullable(),
  ttftMs: z.number().nullable(),
  streamMs: z.number().nullable(),
  totalMs: z.number().nullable(),
  decodeTokPerSec: z.number().nullable(),
  overallTokPerSec: z.number().nullable(),
  startedAtMs: z.number().nullable(),
  completedAtMs: z.number().nullable(),
});
export type AggregateSpeed = z.infer<typeof AggregateSpeedSchema>;

export const SpeedReadInputSchema = z.object({
  agentId: z.string().min(1),
});
export type SpeedReadInput = z.infer<typeof SpeedReadInputSchema>;

export const SpeedReadOutputSchema = z.object({
  agentId: z.string(),
  provider: z.string().nullable(),
  source: SpeedDataSourceSchema,
  hasExactTtft: z.boolean(),
  turnCount: z.number().int().nonnegative(),
  activeStepStartedAtMs: z.number().nullable(),
  latestStep: StepSpeedSchema.nullable(),
  currentTurn: AggregateSpeedSchema.nullable(),
  session: AggregateSpeedSchema.nullable(),
  recentSteps: z.array(StepSpeedSchema),
  updatedAtMs: z.number(),
});
export type SpeedReadOutput = z.infer<typeof SpeedReadOutputSchema>;

export const speedReadRpc = defineRpc({
  name: "speed.read",
  input: SpeedReadInputSchema,
  output: SpeedReadOutputSchema,
});

export const TokenSpeedSettingsSchema = z.object({
  pillBasis: PillBasisSchema.default("latest"),
  formula: SpeedFormulaSchema.default("decode"),
  showTtftInPill: z.boolean().default(false),
  showLiveTimer: z.boolean().default(true),
});
export type TokenSpeedSettings = z.infer<typeof TokenSpeedSettingsSchema>;

export const DEFAULT_TOKEN_SPEED_SETTINGS: TokenSpeedSettings = {
  pillBasis: "latest",
  formula: "decode",
  showTtftInPill: false,
  showLiveTimer: true,
};

export const tokenSpeedSettings = defineSettings({
  id: "token-speed",
  scope: "host",
  version: 1,
  schema: TokenSpeedSettingsSchema,
});
