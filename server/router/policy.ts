import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { modalitySchema, sizeClassSchema } from "../catalog/schema";
import type { TaskType } from "./classify";
import { UTILITY_PRESETS } from "./utility";

/**
 * Static routing policy (`routing.config.yaml`), validated with Zod. Behavior
 * changes without code changes; Phase 2 swaps the decision function behind the
 * same Router interface.
 */

/** Sorts a caller may ask for with `provider.sort`. */
export const sortSchema = z.enum(["default", "price", "latency", "throughput"]);

/**
 * Policy-internal sorts also allow `quality` (selected by `:exacto`) and
 * `learned` (the trained ranker). `learned` is only ever a policy default or a
 * virtual-model choice; it is not a public model-id variant.
 */
export const routingSortSchema = z.enum(["default", "price", "latency", "throughput", "quality", "learned", "smart"]);
export type SortStrategy = z.infer<typeof routingSortSchema>;

const selectorSchema = z
  .object({
    models: z.array(z.string()).optional(),
    select: z
      .object({
        sizeClass: z.array(sizeClassSchema).optional(),
        minContext: z.number().int().min(0).optional(),
        requires: z.array(z.string()).optional(),
        /** Consider the whole routable catalog, then let the strategy rank it. */
        all: z.boolean().optional(),
        limit: z.number().int().min(1).max(5_000).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const whenSchema = z
  .object({
    promptTokensLt: z.number().int().min(0).optional(),
    promptTokensGt: z.number().int().min(0).optional(),
    taskType: z
      .array(z.enum(["code", "math", "reasoning", "knowledge", "summarization", "general"]))
      .optional(),
    hasImages: z.boolean().optional(),
    hasTools: z.boolean().optional(),
    hasJsonSchema: z.boolean().optional(),
  })
  .strict();
export type RuleWhen = z.infer<typeof whenSchema>;

export const ruleSchema = z
  .object({
    name: z.string().min(1),
    when: whenSchema,
    use: z
      .object({
        chain: z.array(z.string()).min(1),
        require: z
          .object({
            modalities: z.array(modalitySchema).optional(),
            parameters: z.array(z.string()).optional(),
          })
          .strict()
          .optional(),
      })
      .strict(),
  })
  .strict();
export type PolicyRule = z.infer<typeof ruleSchema>;

export const policyConfigSchema = z
  .object({
    version: z.literal(1),
    defaults: z
      .object({
        sort: routingSortSchema.default("default"),
        maxAttempts: z.number().int().min(1).max(16).default(4),
        allowFallbacks: z.boolean().default(true),
        /**
         * `auto` uses the trained ranker when one is loaded and falls back to
         * the deterministic rules otherwise. `learned` requires it; `static`
         * ignores it entirely. Static is the default: a fresh install should
         * not silently change ordering because an optional artifact exists.
         */
        strategy: z.enum(["static", "auto", "learned"]).default("static"),
        /** How the learned path trades quality against price. */
        utility: z.enum(UTILITY_PRESETS).default("balanced"),
        /**
         * Escalate at most one tier when a configured verifier returns a failure.
         * The router has no verifier in this milestone, so the switch is carried
         * and enforced by `escalationDecision`, never by guessing at answer quality.
         */
        escalateOnVerifierFail: z.boolean().default(false),
      })
      .strict()
      .default({
        sort: "default",
        maxAttempts: 4,
        allowFallbacks: true,
        strategy: "static",
        utility: "balanced",
        escalateOnVerifierFail: false,
      }),
    tiers: z.record(z.string(), selectorSchema).default({}),
    virtual: z
      .record(
        z.string(),
        z
          .object({
            chain: z.array(z.string()).optional(),
            fallbackChain: z.array(z.string()).optional(),
            rules: z.array(z.string()).optional(),
            select: selectorSchema.shape.select,
            sort: routingSortSchema.optional(),
          })
          .strict(),
      )
      .default({}),
    rules: z.array(ruleSchema).default([]),
  })
  .strict();
export type PolicyConfig = z.infer<typeof policyConfigSchema>;

export function loadPolicy(yamlText: string): PolicyConfig {
  let raw: unknown;
  try {
    raw = parseYaml(yamlText);
  } catch (error) {
    throw new Error(`Policy is not valid YAML: ${(error as Error).message}`);
  }
  if (raw !== undefined && (raw === null || typeof raw !== "object" || Array.isArray(raw))) {
    throw new Error("Policy must be a YAML mapping.");
  }
  // A policy file is a patch over the default policy, not a replacement. A file
  // that only sets `defaults.strategy` must keep the default tiers and virtual
  // models; otherwise `router/rules` silently stops existing.
  const merged = mergePolicy(defaultPolicy(), raw as Record<string, unknown> | undefined);
  const parsed = policyConfigSchema.safeParse(merged);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`Policy is invalid at ${issue?.path.join(".") || "root"}: ${issue?.message ?? "unknown"}`);
  }
  return parsed.data;
}

/** Objects merge recursively; arrays replace so a rule list is never appended by accident. */
function mergePolicy(base: unknown, patch: unknown): unknown {
  if (patch === undefined) return base;
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return patch;
  if (base === null || typeof base !== "object" || Array.isArray(base)) return patch;
  const output: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    output[key] = mergePolicy(output[key], value);
  }
  return output;
}

export function defaultPolicy(): PolicyConfig {
  return policyConfigSchema.parse({
    version: 1,
    defaults: {
      sort: "default",
      maxAttempts: 4,
      allowFallbacks: true,
      strategy: "static",
      utility: "balanced",
      escalateOnVerifierFail: false,
    },
    tiers: {
      tiny: { select: { sizeClass: ["tiny", "small"] } },
      medium: { select: { sizeClass: ["medium"], minContext: 32_000 } },
      large: { select: { sizeClass: ["large", "frontier"] } },
    },
    virtual: {
      "router/tiny": { chain: ["tiny"] },
      "router/large": { chain: ["large"] },
      "router/rules": {
        rules: ["vision", "short-simple", "code", "math-reasoning"],
        fallbackChain: ["medium", "large"],
      },
      "router/cheapest": { select: {}, sort: "price" },
      "router/fastest": { select: {}, sort: "throughput" },
      // Evidence-driven: rank the whole routable catalog with the trained
      // ranker. Falls back to the static default ordering when no artifact or
      // research index is loaded.
      "router/best": { select: { all: true }, sort: "learned" },
      "router/smart": { select: { all: true }, sort: "smart" },
      "router/auto": { chain: ["router/best"] },
    },
    rules: [
      {
        name: "vision",
        when: { hasImages: true },
        use: { chain: ["large"], require: { modalities: ["image"] } },
      },
      {
        name: "short-simple",
        when: { promptTokensLt: 400, taskType: ["general", "knowledge"], hasTools: false },
        use: { chain: ["tiny", "medium"] },
      },
      {
        name: "code",
        when: { taskType: ["code"] },
        use: { chain: ["medium", "large"] },
      },
      {
        name: "math-reasoning",
        when: { taskType: ["math", "reasoning"] },
        use: { chain: ["large"] },
      },
    ],
  });
}

/** First matching rule wins; order in the policy is the priority. */
export function matchRule(
  rules: readonly PolicyRule[],
  features: { promptTokensEst: number; taskType: TaskType; hasImages: boolean; hasTools: boolean; hasJsonSchema: boolean },
): PolicyRule | null {
  for (const rule of rules) {
    const when = rule.when;
    if (when.promptTokensLt !== undefined && features.promptTokensEst >= when.promptTokensLt) continue;
    if (when.promptTokensGt !== undefined && features.promptTokensEst <= when.promptTokensGt) continue;
    if (when.taskType && !when.taskType.includes(features.taskType)) continue;
    if (when.hasImages !== undefined && when.hasImages !== features.hasImages) continue;
    if (when.hasTools !== undefined && when.hasTools !== features.hasTools) continue;
    if (when.hasJsonSchema !== undefined && when.hasJsonSchema !== features.hasJsonSchema) continue;
    return rule;
  }
  return null;
}

export function clampPolicy(policy: PolicyConfig): PolicyConfig {
  return { ...policy, defaults: { ...policy.defaults, maxAttempts: Math.min(16, Math.max(1, policy.defaults.maxAttempts)) } };
}

/** Default policy as YAML, used by the eval/analyze path when no file is supplied. */
export function defaultPolicyYaml(): string {
  return [
    "version: 1",
    "defaults:",
    "  sort: default",
    "  maxAttempts: 4",
    "  allowFallbacks: true",
    "  strategy: static",
    "  utility: balanced",
    "  escalateOnVerifierFail: false",
    "tiers:",
    "  tiny:",
    "    select:",
    "      sizeClass: [tiny, small]",
    "  medium:",
    "    select:",
    "      sizeClass: [medium]",
    "      minContext: 32000",
    "  large:",
    "    select:",
    "      sizeClass: [large, frontier]",
    "virtual:",
    '  "router/tiny": { chain: [tiny] }',
    '  "router/large": { chain: [large] }',
    '  "router/rules": { rules: [vision, short-simple, code, math-reasoning], fallbackChain: [medium, large] }',
    '  "router/cheapest": { select: {}, sort: price }',
    '  "router/fastest": { select: {}, sort: throughput }',
    '  "router/best": { select: { all: true }, sort: learned }',
    '  "router/smart": { select: { all: true }, sort: smart }',
    '  "router/auto": { chain: [router/best] }',
    "rules:",
    "  - name: vision",
    "    when: { hasImages: true }",
    "    use: { chain: [large], require: { modalities: [image] } }",
    "  - name: short-simple",
    "    when: { promptTokensLt: 400, taskType: [general, knowledge], hasTools: false }",
    "    use: { chain: [tiny, medium] }",
    "  - name: code",
    "    when: { taskType: [code] }",
    "    use: { chain: [medium, large] }",
    "  - name: math-reasoning",
    "    when: { taskType: [math, reasoning] }",
    "    use: { chain: [large] }",
  ].join("\n") + "\n";
}
