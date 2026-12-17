import { z } from "zod";
import { PICO_PER_USD } from "../../core/money";

/**
 * Benchmark wire and storage contract. Shared by the engine, the Admin API,
 * the CLI, and (through a re-export) the console.
 */

export const taskCategorySchema = z.enum(["code", "math", "reasoning", "knowledge", "summarization", "general"]);
export type TaskCategory = z.infer<typeof taskCategorySchema>;

export const suiteSourceSchema = z.enum(["builtin", "upload", "huggingface", "manual"]);
export type SuiteSource = z.infer<typeof suiteSourceSchema>;

export const chatMessageSchema = z.object({
  role: z.enum(["system", "user", "assistant"]),
  content: z.string(),
});
export type BenchMessage = z.infer<typeof chatMessageSchema>;

export const scorerSpecSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("exact") }),
  z.object({
    kind: z.literal("contains"),
    value: z.string().min(1),
    caseSensitive: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("regex"),
    pattern: z.string().min(1),
    flags: z.string().optional(),
  }),
  z.object({ kind: z.literal("numeric"), tolerance: z.number().min(0).optional() }),
  z.object({ kind: z.literal("choice") }),
  z.object({ kind: z.literal("json-schema"), schema: z.record(z.string(), z.unknown()) }),
  z.object({ kind: z.literal("judge"), rubricId: z.string().min(1) }),
  z.object({ kind: z.literal("code-exec") }),
  z.object({ kind: z.literal("none") }),
]);
export type ScorerSpec = z.infer<typeof scorerSpecSchema>;

export const taskSchema = z.object({
  id: z.string().min(1),
  suiteId: z.string().min(1),
  index: z.number().int().min(0),
  category: taskCategorySchema,
  messages: z.array(chatMessageSchema).min(1),
  scorer: scorerSpecSchema,
  expected: z.unknown().optional(),
  meta: z.record(z.string(), z.unknown()).optional(),
});
export type BenchTask = z.infer<typeof taskSchema>;

export const suiteSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(120),
  description: z.string().max(2_000).default(""),
  source: suiteSourceSchema,
  license: z.string().optional(),
  attribution: z.string().optional(),
  contentHash: z.string().min(1),
  taskCount: z.number().int().min(0),
  createdAt: z.number().int().min(0),
});
export type BenchSuite = z.infer<typeof suiteSchema>;

export const candidateSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("model"), modelId: z.string().min(1), providerId: z.string().min(1).optional() }),
  z.object({ kind: z.literal("router"), routerId: z.string().min(1) }),
]);
export type Candidate = z.infer<typeof candidateSchema>;

export function candidateKey(candidate: Candidate): string {
  return candidate.kind === "model" ? `model:${candidate.modelId}` : `router:${candidate.routerId}`;
}

export const judgeConfigSchema = z.object({
  model: z.string().min(1),
  rubricId: z.string().min(1),
  /** Self-grading is allowed only through an explicit override. */
  allowCandidateJudge: z.boolean().default(false),
});
export type JudgeConfig = z.infer<typeof judgeConfigSchema>;

export const runConfigSchema = z
  .object({
    suiteId: z.string().min(1),
    taskLimit: z.number().int().min(1).max(10_000).optional(),
    sampleSeed: z.number().int().min(0).default(0),
    candidates: z.array(candidateSchema).min(1).max(6),
    pinProvider: z.boolean().default(true),
    temperature: z.number().min(0).max(2).default(0),
    maxTokens: z.number().int().min(1).max(100_000).default(1_024),
    /**
     * "off" asks local (Ollama) models to answer without a thinking phase, as
     * Playground does. Cloud models are never sent the flag. Defaults to "on"
     * so stored runs keep the meaning they were measured with.
     */
    localThinking: z.enum(["on", "off"]).default("on"),
    repeats: z.number().int().min(1).max(10).default(1),
    concurrency: z.number().int().min(1).max(50).default(4),
    perProviderConcurrency: z.number().int().min(1).max(20).default(2),
    /** Hard cap. A run cannot be created without it. */
    budgetUsd: z.number().min(1 / PICO_PER_USD, "A spending limit is required.").max(Number.MAX_SAFE_INTEGER / PICO_PER_USD),
    /** `pairwise` grades two answers head to head instead of scoring each one. */
    mode: z.enum(["score", "pairwise"]).default("score"),
    judge: judgeConfigSchema.optional(),
  })
  .superRefine((config, ctx) => {
    const modelIds = new Set(config.candidates.flatMap((c) => (c.kind === "model" ? [c.modelId] : [])));
    if (!config.judge?.allowCandidateJudge && config.judge && modelIds.has(config.judge.model)) {
      ctx.addIssue({
        code: "custom",
        path: ["judge", "model"],
        message: "The AI grader can't also be a candidate. Choose another model or allow self-grading explicitly.",
      });
    }
    if (config.mode === "pairwise") {
      if (config.candidates.length !== 2) {
        ctx.addIssue({
          code: "custom",
          path: ["candidates"],
          message: "Head-to-head runs compare exactly two candidates.",
        });
      }
      if (!config.judge) {
        ctx.addIssue({
          code: "custom",
          path: ["judge"],
          message: "Head-to-head runs need an AI grader to pick a winner.",
        });
      }
    }
    const unique = new Set(config.candidates.map(candidateKey));
    if (unique.size !== config.candidates.length) {
      ctx.addIssue({ code: "custom", path: ["candidates"], message: "Each model can appear only once." });
    }
  });
export type RunConfig = z.infer<typeof runConfigSchema>;

export const runStatusSchema = z.enum([
  "draft",
  "ready",
  "running",
  "paused",
  /** Work is done; the cached summary is still being computed. */
  "finalizing",
  "completed",
  "cancelled",
  "failed",
]);
export type RunStatus = z.infer<typeof runStatusSchema>;

export const itemStateSchema = z.enum(["pending", "leased", "done", "failed", "skipped"]);
export type ItemState = z.infer<typeof itemStateSchema>;

export const runManifestSchema = z.object({
  catalogVersion: z.string(),
  gatewayVersion: z.string(),
  policyVersion: z.string().nullable(),
  suiteHash: z.string(),
  configHash: z.string(),
  startedAt: z.number().int(),
  endpointsServed: z.record(z.string(), z.array(z.string())),
  energyTableVersion: z.string(),
  /** Absent on runs recorded before scorer versions were tracked (version 1). */
  scorerVersion: z.string().optional(),
});
export type RunManifest = z.infer<typeof runManifestSchema>;

export const benchRunSchema = z.object({
  id: z.string(),
  suiteId: z.string(),
  suiteName: z.string(),
  status: runStatusSchema,
  config: runConfigSchema,
  manifest: runManifestSchema.nullable(),
  summary: z.unknown().nullable(),
  /** Confirmed charges plus conservative reserves for attempts with unknown usage. */
  spendPico: z.number().int().min(0),
  stoppedAtBudget: z.boolean().default(false),
  createdAt: z.number().int(),
  startedAt: z.number().int().nullable(),
  finishedAt: z.number().int().nullable(),
  error: z.string().nullable(),
});
export type BenchRun = z.infer<typeof benchRunSchema>;

export const benchItemSchema = z.object({
  id: z.string(),
  runId: z.string(),
  taskId: z.string(),
  candidateKey: z.string(),
  candidate: candidateSchema,
  repeatIdx: z.number().int().min(0),
  state: itemStateSchema,
  leasedUntil: z.number().int().nullable(),
  attempts: z.number().int().min(0),
  output: z.string().nullable(),
  score: z.number().min(0).max(1).nullable(),
  scoreDetail: z.unknown().nullable(),
  finishReason: z.string().nullable(),
  endpointId: z.string().nullable(),
  providerServed: z.string().nullable(),
  servedModel: z.string().nullable(),
  ttfbMs: z.number().nullable(),
  totalMs: z.number().nullable(),
  tokensIn: z.number().int().min(0).nullable(),
  tokensOut: z.number().int().min(0).nullable(),
  costPico: z.number().int().min(0).default(0),
  judgeCostPico: z.number().int().min(0).default(0),
  error: z.string().nullable(),
  requestLogId: z.string().nullable(),
});
export type BenchItem = z.infer<typeof benchItemSchema>;
