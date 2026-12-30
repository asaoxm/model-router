import { z } from "zod";
import { modelResearchSchema } from "../../../server/catalog/schema";

/**
 * Wire contract for the Admin API. These schemas are the single source of truth
 * for the mock handlers today and for the Hono/Zod routes on the gateway later.
 */

export const runtimeSchema = z.enum(["local", "worker"]);
export type Runtime = z.infer<typeof runtimeSchema>;

export const capabilitySchema = z.enum(["tools", "vision", "reasoning", "json", "embedding"]);
export type Capability = z.infer<typeof capabilitySchema>;

export const providerStatusSchema = z.enum(["ready", "degraded", "paused", "missing_key"]);
export type ProviderStatus = z.infer<typeof providerStatusSchema>;

export const providerSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["cloud", "local"]),
  status: providerStatusSchema,
  keySet: z.boolean(),
  keyTail: z.string().nullable(),
  modelCount: z.number(),
  docsUrl: z.string().nullable(),
  secretName: z.string().nullable(),
  /** Extra catalog detail for exports; absent on older payloads. */
  baseUrl: z.string().nullable().optional(),
  dataPolicy: z
    .object({ trainsOnData: z.boolean().nullable(), retention: z.string(), zdr: z.boolean() })
    .nullable()
    .optional(),
  /** From the last 24 hours of requests (decision 0038); null when there were none. */
  health: z
    .object({ label: z.enum(["healthy", "degraded", "failing", "quiet"]), summary: z.string() })
    .nullable()
    .optional(),
});
export type Provider = z.infer<typeof providerSchema>;

export const endpointSchema = z.object({
  id: z.string(),
  modelId: z.string(),
  providerId: z.string(),
  providerName: z.string(),
  providerModelId: z.string(),
  contextWindow: z.number(),
  inputPricePerMTok: z.number(),
  outputPricePerMTok: z.number(),
  quantization: z.string().nullable(),
  status: z.enum(["ready", "degraded", "paused"]),
  local: z.boolean(),
  latencyMs: z.number(),
  /** Extra catalog detail for exports; absent on older payloads. */
  maxCompletionTokens: z.number().nullable().optional(),
  cacheReadPricePerMTok: z.number().nullable().optional(),
  cacheWritePricePerMTok: z.number().nullable().optional(),
  requestPricePerMTok: z.number().nullable().optional(),
  supportedParameters: z.array(z.string()).optional(),
  source: z
    .object({ name: z.string(), confidence: z.string(), fetchedAt: z.string() })
    .nullable()
    .optional(),
});
export type Endpoint = z.infer<typeof endpointSchema>;

export const modelSchema = z.object({
  id: z.string(),
  author: z.string(),
  slug: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  contextWindow: z.number(),
  maxOutput: z.number().nullable(),
  capabilities: z.array(capabilitySchema),
  inputPricePerMTok: z.number(),
  outputPricePerMTok: z.number(),
  providerCount: z.number(),
  ready: z.boolean(),
  tier: z.enum(["small", "medium", "large"]),
  releasedAt: z.number(),
  /** Extra catalog detail for exports; absent on older payloads. */
  family: z.string().nullable().optional(),
  modalities: z
    .object({ input: z.array(z.string()), output: z.array(z.string()) })
    .nullable()
    .optional(),
  openWeights: z.boolean().nullable().optional(),
  aliases: z.array(z.string()).optional(),
  research: modelResearchSchema.optional(),
  publishedPrice: z.object({ input: z.number().nullable(), output: z.number().nullable() }).optional(),
});
export type Model = z.infer<typeof modelSchema>;

export const modelPageSchema = z.object({
  items: z.array(modelSchema),
  total: z.number(),
  nextCursor: z.string().nullable(),
});
export type ModelPage = z.infer<typeof modelPageSchema>;

/** A complete, self-contained catalog download: every model, provider and endpoint. */
/** The daily check for new models. */
export const catalogWatchSchema = z.object({
  /** False on Workers and with a fixed catalog: there is nothing to check there. */
  available: z.boolean(),
  auto: z.boolean(),
  checking: z.boolean(),
  checkedAt: z.number().nullable(),
  canGoBack: z.boolean(),
  sources: z.array(z.object({ name: z.string(), ok: z.boolean(), message: z.string() })),
  held: z.array(z.object({
    id: z.string(), kind: z.enum(["everything", "address", "key", "price"]), subject: z.string(), before: z.string(), after: z.string(),
    /** When it is used without an answer; null when it needs one. */
    usedFrom: z.number().nullable(),
  })),
  news: z.array(z.object({
    modelId: z.string(), name: z.string(), maker: z.string(), released: z.string().nullable(), seenAt: z.number(), suggestedFor: z.array(z.string()),
    evidence: z.enum(["published", "estimated"]).nullable(),
    /** USD per million tokens at the usual offer; null when no price is listed. */
    pricePerMTok: z.object({ input: z.number(), output: z.number() }).nullable(),
  })),
  unlisted: z.array(z.object({ providerId: z.string(), id: z.string(), seenAt: z.number() })),
});
export type CatalogWatchStatus = z.infer<typeof catalogWatchSchema>;

export const catalogExportSchema = z.object({
  exportedAt: z.number(),
  catalogVersion: z.string(),
  generatedAt: z.number(),
  source: z.object({
    name: z.string(),
    url: z.string(),
    license: z.string(),
    attribution: z.string(),
  }),
  counts: z.object({
    providers: z.number(),
    models: z.number(),
    endpoints: z.number(),
  }),
  providers: z.array(providerSchema),
  models: z.array(modelSchema),
  endpoints: z.array(endpointSchema),
});
export type CatalogExport = z.infer<typeof catalogExportSchema>;

export const statusSchema = z.object({
  runtime: runtimeSchema,
  version: z.string(),
  catalogVersion: z.string(),
  catalogUpdatedAt: z.number(),
  catalogSize: z.number(),
  health: z.enum(["running", "degraded", "setup_needed"]),
  authRequired: z.boolean(),
  adminTokenConfigured: z.boolean(),
  baseUrl: z.string(),
});
export type GatewayStatus = z.infer<typeof statusSchema>;

export const seriesPointSchema = z.object({ t: z.number(), v: z.number() });
export type SeriesPoint = z.infer<typeof seriesPointSchema>;

export const statsSchema = z.object({
  range: z.enum(["1h", "24h", "7d"]),
  requests: z.number(),
  spendUsd: z.number(),
  avgLatencyMs: z.number(),
  errorRate: z.number(),
  requestSeries: z.array(seriesPointSchema),
  spendSeries: z.array(seriesPointSchema),
  latencySeries: z.array(seriesPointSchema),
});
export type Stats = z.infer<typeof statsSchema>;

export const tierSchema = z.enum(["small", "medium", "large"]);
export type Tier = z.infer<typeof tierSchema>;

export const presetSchema = z.enum(["balanced", "cheapest", "fastest", "best_quality", "custom"]);
export type Preset = z.infer<typeof presetSchema>;

export const conditionSchema = z.enum(["image", "tools", "short", "code", "math", "long"]);
export type Condition = z.infer<typeof conditionSchema>;

export const targetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("tier"), tier: tierSchema }),
  z.object({ kind: z.literal("model"), modelId: z.string() }),
  z.object({ kind: z.literal("chain"), tiers: z.array(tierSchema).min(1) }),
]);
export type RoutingTarget = z.infer<typeof targetSchema>;

export const fallbackSchema = z.object({
  id: z.string(),
  label: z.string(),
  target: targetSchema,
});
export type Fallback = z.infer<typeof fallbackSchema>;

export const ruleSchema = z.object({
  id: z.string(),
  when: conditionSchema,
  target: targetSchema,
});
export type Rule = z.infer<typeof ruleSchema>;

export const policySchema = z.object({
  preset: presetSchema,
  fallbacks: z.array(fallbackSchema),
  rules: z.array(ruleSchema),
  advancedYaml: z.string().nullable(),
  updatedAt: z.number(),
});
export type Policy = z.infer<typeof policySchema>;

export const traceCandidateSchema = z.object({
  modelId: z.string(),
  modelName: z.string(),
  tier: tierSchema,
  providerId: z.string(),
  providerName: z.string(),
  estimatedCostUsd: z.number().nullable(),
  latencyMs: z.number(),
  reason: z.string().nullable(),
});
export type TraceCandidate = z.infer<typeof traceCandidateSchema>;

export const traceSchema = z.object({
  id: z.string(),
  createdAt: z.number(),
  selected: traceCandidateSchema,
  fallbacks: z.array(traceCandidateSchema),
  filtered: z.array(traceCandidateSchema),
  signals: z.array(z.string()),
  rulesApplied: z.array(z.string()),
});
export type RoutingTrace = z.infer<typeof traceSchema>;

const assessmentAdvice = z.object({ recommended: z.boolean(), reason: z.string() });
const recommendationSchema = z.object({
  modelId: z.string(), modelName: z.string(), providerId: z.string(), providerName: z.string(),
  configured: z.boolean(), estimatedCostUsd: z.number().nullable(),
  evidence: z.enum(["user", "benchmark", "catalog"]), reasoning: z.array(z.string()), surface: z.enum(["gateway", "native"]),
  chance: z.number().nullable(), points: z.number(),
});
export type Recommendation = z.infer<typeof recommendationSchema>;
/** What the user can use; the server chooses the three picks from it. */
export const accessSchema = z.enum(["claude", "chatgpt", "gemini", "cursor", "keys", "local"]);
export type Access = z.infer<typeof accessSchema>;
export const workKindSchema = z.enum(["chat", "agent"]);
export type WorkKind = z.infer<typeof workKindSchema>;
export const smartRoutingSchema = z.object({
  assessment: z.object({
    task: z.string(), complexity: z.enum(["simple", "moderate", "complex"]), modalities: z.array(z.string()),
    structuredOutput: z.boolean(), estimatedOutputTokens: z.number(), notes: z.array(z.string()),
    research: assessmentAdvice, planning: assessmentAdvice, decomposition: assessmentAdvice.extend({ steps: z.array(z.string()) }),
  }),
  available: z.array(recommendationSchema), overall: z.array(recommendationSchema), native: z.array(recommendationSchema),
  notes: z.array(z.string()),
  /** A chat answer or a coding agent's task. The two cost very different amounts. */
  work: z.object({ kind: workKindSchema, guessed: z.boolean() }),
  picks: z.array(z.object({ kind: z.enum(["best", "value", "free"]), option: recommendationSchema.nullable(), note: z.string().nullable() })),
  /** A clearly better model that is not on the user's list. */
  outside: recommendationSchema.nullable(),
});
export type SmartRoutingResult = z.infer<typeof smartRoutingSchema>;

/** A Compare top 3 pick as stored on the server. See decision 0024. */
export const preferenceLabelSchema = z.object({
  id: z.string(),
  createdAt: z.number(),
  promptHash: z.string(),
  task: z.string(),
  candidates: z.array(z.object({ modelId: z.string(), providerId: z.string().nullable() })),
  winnerModelId: z.string(),
  prompt: z.string().nullable(),
});
export type PreferenceLabel = z.infer<typeof preferenceLabelSchema>;

export const labelSummarySchema = z.object({
  labels: z.number(),
  minComparisons: z.number(),
  weight: z.number(),
  rows: z.array(z.object({
    task: z.string(), modelId: z.string(), wins: z.number(), comparisons: z.number(), chanceWins: z.number(),
    low: z.number(), high: z.number(), active: z.boolean(),
  })),
});
export type LabelSummary = z.infer<typeof labelSummarySchema>;

/**
 * Test prompt variants on the user's own examples. A spending limit is
 * required, and calls are capped so a Worker stays inside its subrequest budget.
 */
export const MAX_PROMPT_TEST_CALLS = 20;
/**
 * Limits of one prompt test. The Worker keeps the small ones (50 subrequests
 * per invocation); the local gateway has no such limit and allows larger tests.
 */
export const promptTestLimitsSchema = z.object({
  maxVariants: z.number().int(),
  maxExamples: z.number().int(),
  maxCalls: z.number().int(),
  /** Local Ollama models that can edit prompts; empty on the Worker. */
  editors: z.array(z.object({ model: z.string(), digest: z.string().nullable() })),
  defaultEditor: z.string().nullable(),
});
export type PromptTestLimits = z.infer<typeof promptTestLimitsSchema>;
export const WORKER_PROMPT_TEST_LIMITS = { maxVariants: 4, maxExamples: 10, maxCalls: MAX_PROMPT_TEST_CALLS } as const;
export const LOCAL_PROMPT_TEST_LIMITS = { maxVariants: 8, maxExamples: 50, maxCalls: 200 } as const;
/** Rubrics an AI grader can use in a prompt test. Faithfulness is left out: it needs a source document. */
export const PROMPT_TEST_RUBRICS = ["correctness", "helpfulness", "instruction_following"] as const;
export const promptTestInputSchema = z
  .object({
    modelId: z.string().trim().min(1).max(200),
    providerId: z.string().trim().min(1).max(100).optional(),
    variants: z.array(z.string().trim().min(1, "Each variant needs text.").max(4_000)).min(2, "Add at least two variants.")
      .max(LOCAL_PROMPT_TEST_LIMITS.maxVariants),
    examples: z
      .array(z.object({ input: z.string().max(4_000), expected: z.string().trim().min(1, "Each example needs an expected answer.").max(500) }).strict())
      .min(1, "Add at least one example.")
      .max(LOCAL_PROMPT_TEST_LIMITS.maxExamples),
    /**
     * "all" runs every version on every example. "halving" screens all versions
     * on the first third of the examples, keeps the original and the better half,
     * and compares them only on the rest, so the screening cannot bias the verdict.
     */
    plan: z.enum(["all", "halving"]).default("all"),
    /** "json": the answer is JSON equal to the expected JSON, key order aside. */
    check: z.enum(["contains", "exact", "regex", "judge", "json"]),
    /** Required when `check` is "judge". The expected answer becomes the grader's reference. */
    judge: z.object({
      model: z.string().trim().min(1).max(200),
      rubric: z.enum(PROMPT_TEST_RUBRICS).default("correctness"),
    }).strict().optional(),
    maxTokens: z.number().int().min(16).max(2_048).default(256),
    budgetUsd: z.number().positive("Set a spending limit above $0.").max(5),
    /**
     * For each variant, the examples it was built from (for example, the failures
     * a fixed version learned from). A variant is never scored on them, so its
     * verdict rests only on examples it has not seen. Variant 1 has none.
     */
    seen: z.array(z.array(z.number().int().min(0).max(49)).max(50)).max(LOCAL_PROMPT_TEST_LIMITS.maxVariants).optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    if (input.seen?.[0]?.length) {
      ctx.addIssue({ code: "custom", path: ["seen", 0], message: "The original is scored on every example." });
    }
    for (const [variant, indices] of (input.seen ?? []).entries()) {
      if (indices.some((index) => index >= input.examples.length)) {
        ctx.addIssue({ code: "custom", path: ["seen", variant], message: "A seen example must be one of the examples." });
      }
    }
    if (input.check === "judge" && !input.judge) {
      ctx.addIssue({ code: "custom", path: ["judge", "model"], message: "Choose a model to grade the answers." });
    }
    if (input.check === "judge" && input.judge?.model === input.modelId) {
      // A model grading its own answers favors its own style.
      ctx.addIssue({ code: "custom", path: ["judge", "model"], message: "The AI grader can't be the model being tested. Choose another model." });
    }
    if (promptTestCalls(input) > LOCAL_PROMPT_TEST_LIMITS.maxCalls) {
      ctx.addIssue({ code: "custom", path: ["examples"], message: `A test can make at most ${LOCAL_PROMPT_TEST_LIMITS.maxCalls} calls.` });
    }
    if (input.plan === "halving" && input.variants.length < 3) {
      ctx.addIssue({ code: "custom", path: ["plan"], message: "Screening needs at least three versions." });
    }
    if (input.plan === "halving" && input.examples.length < 3) {
      ctx.addIssue({ code: "custom", path: ["plan"], message: "Screening needs at least three examples." });
    }
    if (input.check === "regex") {
      for (const [index, example] of input.examples.entries()) {
        try {
          new RegExp(example.expected);
        } catch {
          ctx.addIssue({ code: "custom", path: ["examples", index, "expected"], message: "That pattern is not a valid regular expression." });
        }
      }
    }
    if (input.check === "json") {
      for (const [index, example] of input.examples.entries()) {
        let value: unknown;
        try {
          value = JSON.parse(example.expected);
        } catch {
          value = undefined;
        }
        if (typeof value !== "object" || value === null) {
          ctx.addIssue({ code: "custom", path: ["examples", index, "expected"], message: `Example ${index + 1}: the expected answer must be a JSON object or array.` });
        }
      }
    }
  });
export type PromptTestInput = z.input<typeof promptTestInputSchema>;

/** Examples used to screen versions, and how many versions go on, under successive halving. */
export function halvingPlan(variants: number, examples: number): { screen: number; survivors: number } {
  return { screen: Math.max(1, Math.ceil(examples / 3)), survivors: 1 + Math.ceil((variants - 1) / 2) };
}

/**
 * Most model calls a test makes, before grading: every variant on every
 * example it has not seen. Under halving, every variant on the screening
 * examples, then the survivors on the rest (an upper bound when some are seen).
 */
export function promptTestCalls(input: {
  variants: readonly string[]; examples: readonly unknown[]; seen?: readonly (readonly number[])[]; plan?: "all" | "halving";
}): number {
  const unseen = (variant: number, from: number, to: number) =>
    to - from - new Set((input.seen?.[variant] ?? []).filter((index) => index >= from && index < to)).size;
  if (input.plan !== "halving") return input.variants.reduce((total, _, variant) => total + unseen(variant, 0, input.examples.length), 0);
  const { screen, survivors } = halvingPlan(input.variants.length, input.examples.length);
  const screening = input.variants.reduce((total, _, variant) => total + unseen(variant, 0, screen), 0);
  const rest = input.variants.map((_, variant) => unseen(variant, screen, input.examples.length));
  const kept = [rest[0]!, ...rest.slice(1).sort((a, b) => b - a).slice(0, survivors - 1)];
  return screening + kept.reduce((total, count) => total + count, 0);
}

export const promptTestResultSchema = z.object({
  modelId: z.string(),
  providerId: z.string(),
  /** The AI grader, when the check is "judge". */
  judge: z.object({ modelId: z.string(), providerId: z.string(), rubric: z.enum(PROMPT_TEST_RUBRICS) }).nullable().optional(),
  estimatedCostUsd: z.number(),
  spentUsd: z.number(),
  stoppedAtBudget: z.boolean(),
  variants: z.array(z.object({
    index: z.number(),
    passes: z.number(),
    completed: z.number(),
    skipped: z.number(),
    low: z.number().nullable(),
    high: z.number().nullable(),
    costUsd: z.number(),
    medianMs: z.number().nullable(),
    /** Examples this variant was not scored on: built from them, or it gives their answer away. */
    excluded: z.number().optional(),
    /** Under halving: dropped after screening, with its screening passes. */
    screening: z.object({ passes: z.number(), completed: z.number(), kept: z.boolean() }).optional(),
    /** Paired against variant 0 (the original); null for the original itself. */
    comparison: z.object({
      wins: z.number(),
      losses: z.number(),
      pValue: z.number(),
      adjustedPValue: z.number(),
      verdict: z.enum(["clearly-better", "clearly-worse", "no-clear-difference"]),
      /**
       * When better but not clearly: about how many more examples, at the same
       * rates, would make the difference clear. Null when more than 1,000.
       */
      moreExamplesNeeded: z.number().nullable().optional(),
    }).nullable(),
  })),
  items: z.array(z.object({
    variant: z.number(),
    example: z.number(),
    passed: z.boolean().nullable(),
    output: z.string(),
    error: z.string().nullable(),
    /** The AI grader's one- or two-sentence reason, when it graded this answer. */
    rationale: z.string().nullable().optional(),
    /** Why this variant was not scored on this example: it was built from it, or it contains its answer. */
    excluded: z.enum(["seen", "leak", "dropped"]).optional(),
    /** Under halving: run only to choose which versions go on; not part of the verdict. */
    screening: z.boolean().optional(),
  })),
  summary: z.string(),
  /**
   * The version to use instead of the original: the highest-passing variant that
   * is clearly better (Holm-adjusted exact McNemar p < 0.05). Null when none is.
   */
  recommended: z.number().nullable().optional(),
});
export type PromptTestResult = z.infer<typeof promptTestResultSchema>;

/**
 * Does a winning version carry over? The original and the version on up to
 * three other models, under one spending limit shared by all of them.
 */
export const promptCarryOverInputSchema = z.object({
  models: z.array(z.string().trim().min(1).max(200)).min(1, "Choose at least one model.").max(3, "Choose at most three models."),
  original: z.string().trim().min(1).max(4_000),
  version: z.string().trim().min(1).max(4_000),
  /** Examples the version was built from; it is not scored on them. */
  seen: z.array(z.number().int().min(0).max(49)).max(50).optional(),
  examples: z.array(z.object({ input: z.string().max(4_000), expected: z.string().trim().min(1).max(500) }).strict())
    .min(1).max(LOCAL_PROMPT_TEST_LIMITS.maxExamples),
  check: z.enum(["contains", "exact", "regex", "judge", "json"]),
  judge: z.object({ model: z.string().trim().min(1).max(200), rubric: z.enum(PROMPT_TEST_RUBRICS).default("correctness") }).strict().optional(),
  maxTokens: z.number().int().min(16).max(2_048).default(256),
  budgetUsd: z.number().positive("Set a spending limit above $0.").max(5),
}).strict();
export type PromptCarryOverInput = z.input<typeof promptCarryOverInputSchema>;

export const promptCarryOverResultSchema = z.object({
  rows: z.array(z.object({
    modelId: z.string(),
    providerId: z.string().nullable(),
    original: z.object({ passes: z.number(), completed: z.number() }).nullable(),
    version: z.object({ passes: z.number(), completed: z.number() }).nullable(),
    comparison: z.object({
      wins: z.number(), losses: z.number(), pValue: z.number(), adjustedPValue: z.number(),
      verdict: z.enum(["clearly-better", "clearly-worse", "no-clear-difference"]),
    }).nullable(),
    /** Why a model was not run, or stopped. */
    note: z.string().nullable(),
  })),
  spentUsd: z.number(),
  stoppedAtBudget: z.boolean(),
  summary: z.string(),
});
export type PromptCarryOverResult = z.infer<typeof promptCarryOverResultSchema>;

/** One saved version of a prompt, with how it scored. Saved only when the user asks. */
export const promptVersionSchema = z.object({
  id: z.string(),
  createdAt: z.number(),
  /** The prompt this is a version of, as the user names it. */
  family: z.string(),
  prompt: z.string(),
  label: z.string(),
  modelId: z.string().nullable(),
  check: z.string().nullable(),
  passes: z.number().nullable(),
  completed: z.number().nullable(),
  verdict: z.enum(["clearly-better", "clearly-worse", "no-clear-difference"]).nullable(),
  adjustedPValue: z.number().nullable(),
  /** The version a test recommended over the original. */
  recommended: z.boolean(),
});
export type PromptVersion = z.infer<typeof promptVersionSchema>;
export const promptVersionsInputSchema = z.object({
  family: z.string().trim().min(1, "Name the prompt.").max(80),
  versions: z.array(promptVersionSchema.omit({ id: true, createdAt: true, family: true }).extend({
    prompt: z.string().trim().min(1).max(4_000),
    label: z.string().trim().min(1).max(80),
    modelId: z.string().max(200).nullable(),
    check: z.string().max(20).nullable(),
  }).strict()).min(1).max(LOCAL_PROMPT_TEST_LIMITS.maxVariants),
}).strict();
export type PromptVersionsInput = z.infer<typeof promptVersionsInputSchema>;
export const promptHistorySchema = z.object({ versions: z.array(promptVersionSchema) });
export type PromptHistory = z.infer<typeof promptHistorySchema>;

/** Task types a routing rule can match; the router's classifier assigns them. */
export const ROUTING_TASK_TYPES = ["code", "math", "reasoning", "knowledge", "summarization", "general"] as const;
export const winnerEligibilitySchema = z.object({
  eligible: z.boolean(),
  comparisons: z.array(z.object({
    other: z.string(), winnerScore: z.number(), otherScore: z.number(), tasks: z.number(), pValue: z.number(), adjustedPValue: z.number(),
  })),
  reason: z.string(),
});
export type WinnerEligibility = z.infer<typeof winnerEligibilitySchema>;
export const winnerRuleSchema = z.object({
  id: z.string(), createdAt: z.number(), runId: z.string(), taskType: z.enum(ROUTING_TASK_TYPES), modelId: z.string(), evidence: z.string(),
});
export type WinnerRuleView = z.infer<typeof winnerRuleSchema>;
export const winnerRuleInputSchema = z.object({
  runId: z.string().min(1).max(100),
  candidateKey: z.string().min(1).max(300),
  taskType: z.enum(ROUTING_TASK_TYPES),
}).strict();
export type WinnerRuleInput = z.infer<typeof winnerRuleInputSchema>;

export const driftScheduleInputSchema = z.object({
  sourceRunId: z.string().min(1).max(100),
  everyHours: z.number().int().min(6).max(24 * 30),
  budgetUsd: z.number().positive().max(5),
}).strict();
export type DriftScheduleInput = z.infer<typeof driftScheduleInputSchema>;
export const driftReportSchema = z.object({
  beforeRunId: z.string(),
  afterRunId: z.string(),
  models: z.array(z.object({
    candidateKey: z.string(), tasks: z.number(), before: z.number(), after: z.number(), pValue: z.number(), adjustedPValue: z.number(),
    verdict: z.enum(["clearly-better", "clearly-worse", "no-clear-difference"]),
  })),
  summary: z.string(),
});
export type DriftReportView = z.infer<typeof driftReportSchema>;
export const driftStateSchema = z.object({
  /** False on Workers: re-runs need the local gateway. */
  available: z.boolean(),
  enabled: z.boolean(),
  dailyBudgetUsd: z.number(),
  reservedTodayUsd: z.number(),
  includePaid: z.boolean(),
  note: z.string(),
  schedules: z.array(z.object({
    id: z.string(), sourceRunId: z.string(), everyHours: z.number(), budgetUsd: z.number(), nextAt: z.number(),
    runIds: z.array(z.string()), latest: driftReportSchema.nullable(),
  })),
});
export type DriftState = z.infer<typeof driftStateSchema>;

export const PROMPT_SUGGESTION_STRATEGIES = ["rewrite", "repair", "answer-only", "reason-first"] as const;
export const MAX_PROMPT_REPAIR_FAILURES = 5;

/** Ask for improved versions of a prompt before scoring them. Free: no paid model is called. */
export const promptSuggestInputSchema = z.object({
  prompt: z.string().trim().min(1, "Enter the prompt to improve.").max(4_000),
  check: z.enum(["contains", "exact", "regex", "judge", "json"]),
  /** How many versions the test has room for, given its examples and call limit. */
  slots: z.number().int().min(1).max(LOCAL_PROMPT_TEST_LIMITS.maxVariants - 1),
  /**
   * Failed answers of the prompt, from a test run. With them, the editor writes a
   * version that fixes that kind of mistake. Hold some failures back: a fixed
   * version is never scored on the examples it learned from.
   */
  failures: z.array(z.object({
    example: z.number().int().min(0).max(49),
    input: z.string().max(4_000),
    expected: z.string().max(500),
    output: z.string().max(2_000),
  }).strict()).min(1).max(MAX_PROMPT_REPAIR_FAILURES).optional(),
  /** All test examples, so a version that gives an answer away is rejected. */
  examples: z.array(z.object({ input: z.string().max(4_000), expected: z.string().max(500) }).strict()).max(50).optional(),
  /** A local Ollama model to edit with, from the limits' editors; the default editor when absent. */
  editorModel: z.string().trim().min(1).max(200).optional(),
}).strict();
export type PromptSuggestInput = z.infer<typeof promptSuggestInputSchema>;

export const promptSuggestionSchema = z.object({
  strategy: z.enum(PROMPT_SUGGESTION_STRATEGIES),
  label: z.string(),
  prompt: z.string(),
  changes: z.array(z.string()),
  /** Examples the version was built from; the test does not score it on them. */
  seen: z.array(z.number()).optional(),
  /** For rewrites and fixes: which editor wrote it, and how, so it can be made again. */
  editor: z.object({
    model: z.string(),
    digest: z.string().nullable(),
    temperature: z.number(),
    seed: z.number(),
    style: z.string().nullable(),
  }).optional(),
});
export type PromptSuggestion = z.infer<typeof promptSuggestionSchema>;

export const promptSuggestResultSchema = z.object({
  suggestions: z.array(promptSuggestionSchema),
  /** Why a strategy was left out, in plain words. */
  notes: z.array(z.string()),
});
export type PromptSuggestResult = z.infer<typeof promptSuggestResultSchema>;

const cascadePolicySchema = z.object({
  passes: z.number(), tasks: z.number(), interval: z.object({ low: z.number(), high: z.number() }).nullable(), costPico: z.number(),
});
const cascadeComparisonSchema = z.object({
  wins: z.number(), losses: z.number(), pValue: z.number(), adjustedPValue: z.number(),
  verdict: z.enum(["clearly-better", "clearly-worse", "no-clear-difference"]),
});
/** Replay of a finished run: cheap model first, strong model when an answer-free check fails. */
export const cascadeReportSchema = z.object({
  cheap: z.string(),
  strong: z.string(),
  pairedTasks: z.number(),
  escalated: z.number(),
  cascade: cascadePolicySchema,
  cheapOnly: cascadePolicySchema,
  strongOnly: cascadePolicySchema,
  vsStrong: cascadeComparisonSchema,
  vsCheap: cascadeComparisonSchema,
  text: z.string(),
});
export type CascadeReport = z.infer<typeof cascadeReportSchema>;

export const MAX_PROMPT_OPTIMIZATION_CHARS = 12_000;
export const promptOptimizationInputSchema = z.object({
  prompt: z.string().max(MAX_PROMPT_OPTIMIZATION_CHARS).refine((prompt) => Boolean(prompt.trim()), "Enter a prompt."),
  inputModalities: z.array(z.enum(["text", "image", "audio", "pdf", "video"])).max(5).optional(),
  usesTools: z.boolean().optional(),
  structuredOutput: z.boolean().optional(),
  max_tokens: z.number().int().min(1).max(1_000_000).optional(),
  work: workKindSchema.optional(),
  access: z.array(accessSchema).max(6).optional(),
  /** The user has answered or skipped the question, so do not ask again. */
  asked: z.boolean().optional(),
  /** The kind of rewrite; "clearer" when absent. */
  style: z.enum(["clearer", "concise", "structured"]).optional(),
}).strict();
export type PromptOptimizationInput = z.infer<typeof promptOptimizationInputSchema>;

export const guideConsentInputSchema = z.object({ agreed: z.boolean() }).strict();
const guideConsentSchema = z.object({ agreed: z.boolean(), at: z.number() });
export type GuideConsent = z.infer<typeof guideConsentSchema>;
/** What the signed-in person chose about saving. `canSave` is false without an account or a database. */
export const guideMeSchema = z.object({ canSave: z.boolean(), consent: guideConsentSchema.nullable(), saved: z.number() });
export type GuideMe = z.infer<typeof guideMeSchema>;

export const guideOutcomeSchema = z.object({
  outcome: z.enum(["yes", "partly", "no"]).nullable(),
  used: z.string().max(200).nullable(),
}).strict();
export type GuideOutcome = z.infer<typeof guideOutcomeSchema>;

/** One task as the guide showed it. Sent only after the person agreed, and checked again on the server. */
export const guideTaskInputSchema = z.object({
  draft: z.string().min(1).max(MAX_PROMPT_OPTIMIZATION_CHARS),
  question: z.string().max(1_000).nullable(),
  asked: z.enum(["no", "answered", "skipped"]),
  answer: z.string().max(4_000).nullable(),
  /** The improved prompt as suggested, and which model wrote it; null for the basic editor. */
  suggested: z.string().max(4 * MAX_PROMPT_OPTIMIZATION_CHARS),
  editor: z.string().max(200).nullable(),
  /** The text that was copied; null while the prompt has not been used. */
  final: z.string().max(4 * MAX_PROMPT_OPTIMIZATION_CHARS).nullable(),
  work: workKindSchema,
  access: z.array(accessSchema).max(6),
  picks: z.array(z.object({ kind: z.enum(["best", "value", "free"]), id: z.string().max(200), name: z.string().max(200), chance: z.number().nullable(), costUsd: z.number().nullable() }).strict()).max(3),
}).strict();
export type GuideTaskInput = z.infer<typeof guideTaskInputSchema>;
export const savedGuideTasksSchema = z.object({
  tasks: z.array(guideTaskInputSchema.extend({ id: z.string(), createdAt: z.number(), updatedAt: z.number(), ...guideOutcomeSchema.shape })),
});
export type SavedGuideTask = z.infer<typeof savedGuideTasksSchema>["tasks"][number];

export const promptOptimizationSchema = z.object({
  optimizedPrompt: z.string(),
  changes: z.array(z.string()),
  clarifyingQuestion: z.string().nullable(),
  source: z.enum(["ollama", "baseline"]),
  model: z.string().nullable(),
  notes: z.array(z.string()),
  original: smartRoutingSchema,
  optimized: smartRoutingSchema,
});
export type PromptOptimization = z.infer<typeof promptOptimizationSchema>;

export const attemptSchema = z.object({
  providerId: z.string(),
  providerName: z.string(),
  modelId: z.string(),
  outcome: z.enum(["success", "error", "timeout", "skipped"]),
  at: z.number(),
  latencyMs: z.number(),
  reason: z.string().nullable(),
});
export type Attempt = z.infer<typeof attemptSchema>;

export const requestSchema = z.object({
  id: z.string(),
  at: z.number(),
  requestedModel: z.string(),
  servedModel: z.string(),
  providerId: z.string(),
  providerName: z.string(),
  latencyMs: z.number(),
  promptTokens: z.number(),
  completionTokens: z.number(),
  costUsd: z.number(),
  status: z.enum(["ok", "error"]),
  retried: z.boolean(),
  attempts: z.array(attemptSchema),
  trace: traceSchema.nullable(),
  prompt: z.string().nullable(),
  response: z.string().nullable(),
  /** The access key that made the request; null for the console and open local mode (decision 0041). */
  keyId: z.string().nullable().optional(),
  /** What routing saw, without prompt text: for health and the routing simulator (decision 0038). */
  features: z.object({
    taskType: z.string(),
    promptTokensEst: z.number(),
    hasImages: z.boolean(),
    hasTools: z.boolean(),
    hasJsonSchema: z.boolean(),
    maxTokens: z.number().nullable(),
  }).nullable().optional(),
});
export type RequestLog = z.infer<typeof requestSchema>;

/** Best of 2–4 Playground answers by an AI grader that is none of them (decision 0042). */
export const bestOfGradeInputSchema = z.object({
  prompt: z.string().min(1).max(30_000),
  answers: z.array(z.object({ id: z.string().min(1).max(80), modelId: z.string().min(1), content: z.string().min(1).max(60_000) })).min(2).max(4),
});
export type BestOfGradeInput = z.infer<typeof bestOfGradeInputSchema>;
export const bestOfGradeResultSchema = z.object({
  winnerId: z.string().nullable(),
  rationale: z.string(),
  graderModel: z.string(),
  costUsd: z.number(),
  budgetUsd: z.number(),
});
export type BestOfGradeResult = z.infer<typeof bestOfGradeResultSchema>;

/** One row of the routing simulator (decision 0040). */
const simulationRowSchema = z.object({
  id: z.string(),
  label: z.string(),
  costUsd: z.number(),
  routable: z.number(),
  unroutable: z.number(),
  latencyMs: z.number().nullable(),
  latencyCoverage: z.number(),
  topModels: z.array(z.object({ modelId: z.string(), share: z.number() })),
});
export const simulationResultSchema = z.object({
  days: z.number(),
  requests: z.number(),
  simulated: z.number(),
  actual: simulationRowSchema,
  presets: z.array(simulationRowSchema),
  notes: z.array(z.string()),
});
export type SimulationResult = z.infer<typeof simulationResultSchema>;

export const requestPageSchema = z.object({
  items: z.array(requestSchema),
  total: z.number(),
  nextCursor: z.string().nullable(),
});
export type RequestPage = z.infer<typeof requestPageSchema>;

export const keyPrivacySchema = z.enum(["any", "zdr", "local"]);
export type KeyPrivacy = z.infer<typeof keyPrivacySchema>;

export const accessKeySchema = z.object({
  id: z.string(),
  name: z.string(),
  note: z.string().nullable(),
  prefix: z.string(),
  createdAt: z.number(),
  lastUsedAt: z.number().nullable(),
  /** Guardrails the gateway enforces for this key (decision 0041). */
  rateLimitPerMin: z.number().nullable().optional(),
  monthlyCapUsd: z.number().nullable().optional(),
  revokedAt: z.number().nullable().optional(),
  /** Hard data rule: any provider, zero-retention providers only, or local models only. */
  privacy: keyPrivacySchema.optional(),
  /** Used when a request asks for "auto"; null keeps the routing policy. */
  defaultRoute: z.string().nullable().optional(),
});
export type AccessKey = z.infer<typeof accessKeySchema>;

export const createdKeySchema = z.object({
  key: accessKeySchema,
  secret: z.string(),
});
export type CreatedKey = z.infer<typeof createdKeySchema>;

export const settingsSchema = z.object({
  keepRequestLog: z.boolean(),
  storePrompts: z.boolean(),
  retentionDays: z.union([z.literal(7), z.literal(30), z.literal(90), z.null()]),
  localAuthEnabled: z.boolean(),
  /** Backend-only guardrails; optional so existing mock payloads stay valid. */
  probeEnabled: z.boolean().optional(),
  probeDailyBudgetUsd: z.number().optional(),
  codeExecEnabled: z.boolean().optional(),
  hfTokenSet: z.boolean().optional(),
  monthlyCapUsd: z.number().nullable().optional(),
});
export type Settings = z.infer<typeof settingsSchema>;

export const sessionSchema = z.object({
  authenticated: z.boolean(),
  authRequired: z.boolean(),
});
export type Session = z.infer<typeof sessionSchema>;

export const policyVersionSchema = z.object({
  id: z.string(),
  createdAt: z.number(),
  policy: policySchema,
  note: z.string(),
  samplePrompt: z.string().optional(),
});
export type PolicyVersion = z.infer<typeof policyVersionSchema>;

export const localRuntimeSchema = z.object({
  id: z.string(),
  name: z.string(),
  detected: z.boolean(),
  modelCount: z.number(),
  baseUrl: z.string(),
});
export type LocalRuntime = z.infer<typeof localRuntimeSchema>;

export const providerTestSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number(),
  message: z.string(),
});
export type ProviderTest = z.infer<typeof providerTestSchema>;

export const chatMessageSchema = z.object({
  role: z.enum(["user", "assistant", "system"]),
  content: z.string(),
});
export type ChatMessage = z.infer<typeof chatMessageSchema>;

export const chatRequestSchema = z.object({
  model: z.string(),
  messages: z.array(chatMessageSchema),
  systemPrompt: z.string().optional(),
  temperature: z.number().optional(),
  maxTokens: z.number().optional(),
  explain: z.boolean().optional(),
});
export type ChatRequest = z.infer<typeof chatRequestSchema>;

/* ------------------------------------------------------------------------ */
/* Benchmarks                                                               */
/* ------------------------------------------------------------------------ */

export const benchCandidateSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("model"), modelId: z.string(), providerId: z.string().optional() }),
  z.object({ kind: z.literal("router"), routerId: z.string() }),
]);
export type BenchCandidate = z.infer<typeof benchCandidateSchema>;

export const benchSuiteSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  source: z.enum(["builtin", "upload", "huggingface", "manual"]),
  license: z.string().optional(),
  attribution: z.string().optional(),
  contentHash: z.string(),
  taskCount: z.number(),
  createdAt: z.number(),
});
export type BenchSuite = z.infer<typeof benchSuiteSchema>;

export const benchTaskSchema = z.object({
  id: z.string(),
  suiteId: z.string(),
  index: z.number(),
  category: z.enum(["code", "math", "reasoning", "knowledge", "summarization", "general"]),
  messages: z.array(chatMessageSchema),
  scorer: z.object({ kind: z.string() }).passthrough(),
  expected: z.unknown().optional(),
  meta: z.record(z.string(), z.unknown()).optional(),
});
export type BenchTask = z.infer<typeof benchTaskSchema>;

export const benchJudgeConfigSchema = z.object({
  model: z.string(),
  rubricId: z.string(),
  allowCandidateJudge: z.boolean().default(false),
});
export type BenchJudgeConfig = z.infer<typeof benchJudgeConfigSchema>;

export const benchRunConfigSchema = z.object({
  suiteId: z.string(),
  taskLimit: z.number().optional(),
  sampleSeed: z.number(),
  candidates: z.array(benchCandidateSchema),
  pinProvider: z.boolean(),
  temperature: z.number(),
  maxTokens: z.number(),
  localThinking: z.enum(["on", "off"]).default("on"),
  repeats: z.number(),
  concurrency: z.number(),
  perProviderConcurrency: z.number(),
  budgetUsd: z.number(),
  /** `pairwise` grades the two answers head to head at finalization. */
  mode: z.enum(["score", "pairwise"]).default("score"),
  judge: benchJudgeConfigSchema.optional(),
});
export type BenchRunConfig = z.infer<typeof benchRunConfigSchema>;

export const benchIntervalSchema = z.object({ low: z.number(), high: z.number() });

export const benchCandidateSummarySchema = z.object({
  candidateKey: z.string(),
  label: z.string(),
  tasks: z.number(),
  completed: z.number(),
  errors: z.number(),
  skipped: z.number(),
  errorRate: z.number(),
  score: z.number().nullable(),
  scoreCI: benchIntervalSchema.nullable(),
  passRate: z.number().nullable(),
  passCI: benchIntervalSchema.nullable(),
  correctCount: z.number(),
  costPico: z.number(),
  costPer1kTasksPico: z.number(),
  costPerCorrectPico: z.number().nullable(),
  ttfbMedianMs: z.number().nullable(),
  ttfbP95Ms: z.number().nullable(),
  totalMedianMs: z.number().nullable(),
  totalP95Ms: z.number().nullable(),
  tokensPerSecMedian: z.number().nullable(),
  energyWhEstimate: z.number(),
  bestValue: z.boolean(),
  lowSample: z.boolean(),
});
export type BenchCandidateSummary = z.infer<typeof benchCandidateSummarySchema>;

export const benchClaimsSchema = z.object({
  category: z.string(),
  version: z.string(),
  generatedAt: z.string(),
  total: z.number(),
  shown: z.number(),
  evidence: z.object({
    A: z.number(),
    B: z.number(),
    C: z.number(),
    D: z.number(),
    none: z.number(),
  }),
  measuredLocally: z.number(),
  supported: z.number(),
  note: z.string(),
  models: z.array(
    z.object({
      id: z.string(),
      tier: z.string(),
      affinity: z.number().nullable(),
      evidence: z.enum(["A", "B", "C", "D"]).nullable(),
      measured: z.object({ runs: z.number(), score: z.number() }).nullable(),
    }),
  ),
});
export type BenchClaims = z.infer<typeof benchClaimsSchema>;

export const benchPairwiseSchema = z.object({
  first: z.object({ key: z.string(), label: z.string() }),
  second: z.object({ key: z.string(), label: z.string() }),
  firstWins: z.number(),
  secondWins: z.number(),
  ties: z.number(),
  judged: z.number(),
  errors: z.number(),
  skipped: z.number(),
  pValue: z.number(),
});
export type BenchPairwise = z.infer<typeof benchPairwiseSchema>;

export const benchSummarySchema = z.object({
  candidates: z.array(benchCandidateSummarySchema),
  tasks: z.number(),
  items: z.number(),
  done: z.number(),
  failed: z.number(),
  skipped: z.number(),
  pending: z.number(),
  spendPico: z.number(),
  stoppedAtBudget: z.boolean(),
  lowSample: z.boolean(),
  sampleNote: z.string(),
  energy: z.object({ basis: z.literal("estimate"), tableVersion: z.string(), caveat: z.string() }),
  pairwise: benchPairwiseSchema.optional(),
});
export type BenchSummary = z.infer<typeof benchSummarySchema>;

export const benchManifestSchema = z.object({
  catalogVersion: z.string(),
  gatewayVersion: z.string(),
  policyVersion: z.string().nullable(),
  suiteHash: z.string(),
  configHash: z.string(),
  startedAt: z.number(),
  endpointsServed: z.record(z.string(), z.array(z.string())),
  energyTableVersion: z.string(),
  scorerVersion: z.string().optional(),
});
export type BenchManifest = z.infer<typeof benchManifestSchema>;

export const benchRunStatusSchema = z.enum([
  "draft",
  "ready",
  "running",
  "paused",
  "finalizing",
  "completed",
  "cancelled",
  "failed",
]);
export type BenchRunStatus = z.infer<typeof benchRunStatusSchema>;

export const benchRunSchema = z.object({
  id: z.string(),
  suiteId: z.string(),
  suiteName: z.string(),
  status: benchRunStatusSchema,
  config: benchRunConfigSchema,
  manifest: benchManifestSchema.nullable(),
  summary: benchSummarySchema.nullable(),
  spendPico: z.number(),
  stoppedAtBudget: z.boolean(),
  createdAt: z.number(),
  startedAt: z.number().nullable(),
  finishedAt: z.number().nullable(),
  error: z.string().nullable(),
});
export type BenchRun = z.infer<typeof benchRunSchema>;

export const benchItemStateSchema = z.enum(["pending", "leased", "done", "failed", "skipped"]);
export type BenchItemState = z.infer<typeof benchItemStateSchema>;

export const benchItemSchema = z.object({
  id: z.string(),
  runId: z.string(),
  taskId: z.string(),
  candidateKey: z.string(),
  candidate: benchCandidateSchema,
  repeatIdx: z.number(),
  state: benchItemStateSchema,
  attempts: z.number(),
  output: z.string().nullable(),
  score: z.number().nullable(),
  finishReason: z.string().nullable(),
  endpointId: z.string().nullable(),
  providerServed: z.string().nullable(),
  servedModel: z.string().nullable(),
  ttfbMs: z.number().nullable(),
  totalMs: z.number().nullable(),
  tokensIn: z.number().nullable(),
  tokensOut: z.number().nullable(),
  costPico: z.number(),
  judgeCostPico: z.number(),
  error: z.string().nullable(),
});
export type BenchItem = z.infer<typeof benchItemSchema>;

export const benchCountsSchema = z.object({
  pending: z.number(),
  leased: z.number(),
  done: z.number(),
  failed: z.number(),
  skipped: z.number(),
});
export type BenchCounts = z.infer<typeof benchCountsSchema>;

export const benchRunDetailSchema = z.object({
  run: benchRunSchema,
  counts: benchCountsSchema,
  progressPct: z.number(),
  /** `queue` means the consumer drives the run; the console only polls. */
  driver: z.enum(["queue", "client"]).default("client"),
});
export type BenchRunDetail = z.infer<typeof benchRunDetailSchema>;

export const benchItemPageSchema = z.object({
  items: z.array(benchItemSchema),
  nextCursor: z.string().nullable(),
});
export type BenchItemPage = z.infer<typeof benchItemPageSchema>;

export const benchStepSchema = z.object({
  executed: z.number(),
  status: benchRunStatusSchema,
  done: z.boolean(),
  needsFinalize: z.boolean(),
  spendPico: z.number(),
  stoppedAtBudget: z.boolean(),
});
export type BenchStep = z.infer<typeof benchStepSchema>;

export const benchStepResultSchema = z.object({ step: benchStepSchema, run: benchRunSchema });
export type BenchStepResult = z.infer<typeof benchStepResultSchema>;

export const benchEstimateSchema = z.object({
  tasks: z.number(),
  items: z.number(),
  costPico: z.number(),
  estimatedUsd: z.number(),
  estimatedMinutes: z.number(),
  judgeCostPico: z.number(),
  unpricedCandidates: z.array(z.string()),
  caveats: z.array(z.string()),
});
export type BenchEstimate = z.infer<typeof benchEstimateSchema>;

export const benchDryRunSchema = z.object({
  dryRun: z.literal(true),
  estimate: benchEstimateSchema,
  defaultBudgetUsd: z.number(),
});
export type BenchDryRun = z.infer<typeof benchDryRunSchema>;

export const benchComparisonSchema = z.object({
  a: z.string(),
  b: z.string(),
  tasks: z.number(),
  scoreA: z.number(),
  scoreB: z.number(),
  difference: z.number(),
  interval: benchIntervalSchema.nullable(),
  pValue: z.number(),
  adjustedPValue: z.number(),
  clear: z.boolean(),
  discordant: z.object({ aOnly: z.number(), bOnly: z.number() }),
  judged: z.boolean(),
  sentence: z.string(),
});
export type BenchComparison = z.infer<typeof benchComparisonSchema>;

export const benchExportSchema = z.object({
  run: benchRunSchema,
  summary: benchSummarySchema.nullable(),
  manifest: benchManifestSchema.nullable(),
  items: z.array(benchItemSchema),
});
export type BenchExport = z.infer<typeof benchExportSchema>;

export const benchReportSchema = z.object({
  routerKey: z.string(),
  baselineKey: z.string(),
  tasks: z.number(),
  qualityRetained: z.number().nullable(),
  costSaved: z.number().nullable(),
  latencySaved: z.number().nullable(),
  energySaved: z.number().nullable(),
  oracleRegret: z
    .object({ avgExtraCostPico: z.number(), avgQualityShortfall: z.number(), routingAccuracy: z.number(), tasks: z.number() })
    .nullable(),
  routingAccuracy: z.number().nullable(),
  pareto: z.array(z.object({ id: z.string(), score: z.number(), costPico: z.number() })),
  headline: z.string().nullable(),
  note: z.string(),
  energy: z.object({ basis: z.literal("estimate"), tableVersion: z.string() }),
});
export type BenchReport = z.infer<typeof benchReportSchema>;
