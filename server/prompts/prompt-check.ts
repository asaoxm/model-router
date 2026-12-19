/**
 * A saved prompt check for CI: a prompt, its examples and a pass rule, with a
 * floor on the pass rate. Optionally the previous version as a baseline: the
 * check then also fails when the prompt is clearly worse than it. Pure.
 */
import { z } from "zod";
import { PROMPT_TEST_RUBRICS, type PromptTestInput, type PromptTestResult } from "../../src/lib/api/schemas";

export const promptCheckSpecSchema = z.object({
  name: z.string().trim().min(1).max(120),
  model: z.string().trim().min(1).max(200),
  prompt: z.string().trim().min(1).max(4_000),
  /** The version this one replaces; the check fails if the prompt is clearly worse. */
  baseline: z.string().trim().min(1).max(4_000).optional(),
  examples: z.array(z.object({ input: z.string().max(4_000), expected: z.string().trim().min(1).max(500) }).strict()).min(1).max(50),
  check: z.enum(["contains", "exact", "regex", "judge", "json"]),
  judge: z.object({ model: z.string().trim().min(1), rubric: z.enum(PROMPT_TEST_RUBRICS).default("correctness") }).strict().optional(),
  maxTokens: z.number().int().min(16).max(2_048).default(256),
  budgetUsd: z.number().positive().max(5),
  /** Lowest pass rate that passes, from 0 to 1. */
  minPassRate: z.number().min(0).max(1),
}).strict();
export type PromptCheckSpec = z.infer<typeof promptCheckSpecSchema>;

/**
 * The prompt test for a check. A test needs two versions; without a baseline
 * the second is the prompt again, marked as seen on every example, so it makes
 * no calls and is never scored.
 */
export function promptCheckTest(spec: PromptCheckSpec): PromptTestInput {
  const base = {
    modelId: spec.model, examples: spec.examples, check: spec.check, maxTokens: spec.maxTokens, budgetUsd: spec.budgetUsd,
    ...(spec.judge ? { judge: spec.judge } : {}),
  };
  if (spec.baseline) return { ...base, variants: [spec.baseline, spec.prompt] };
  return { ...base, variants: [spec.prompt, spec.prompt], seen: [[], spec.examples.map((_, index) => index)] };
}

export interface PromptCheckOutcome {
  passed: boolean;
  /** One line for the CI log, from a template. */
  line: string;
}

export function evaluatePromptCheck(spec: PromptCheckSpec, result: PromptTestResult): PromptCheckOutcome {
  const tested = result.variants[spec.baseline ? 1 : 0];
  const percent = (value: number) => `${Math.round(value * 100)}%`;
  if (!tested || tested.completed === 0) return { passed: false, line: `FAIL ${spec.name}: no example completed.` };
  const rate = tested.passes / tested.completed;
  const problems: string[] = [];
  if (result.stoppedAtBudget || tested.skipped) problems.push(`${tested.skipped} example${tested.skipped === 1 ? "" : "s"} did not run (spending limit or errors)`);
  if (rate < spec.minPassRate) problems.push(`pass rate ${percent(rate)} is below ${percent(spec.minPassRate)}`);
  const verdict = tested.comparison?.verdict;
  if (spec.baseline && verdict === "clearly-worse") problems.push("it is clearly worse than the baseline");
  const score = `${tested.passes}/${tested.completed} on ${result.modelId}`;
  const against = spec.baseline && tested.comparison
    ? `; against the baseline: ${verdict === "clearly-better" ? "clearly better" : verdict === "clearly-worse" ? "clearly worse" : "no clear difference"}`
    : "";
  return problems.length
    ? { passed: false, line: `FAIL ${spec.name}: ${score}${against}. ${problems.join("; ")}.` }
    : { passed: true, line: `ok   ${spec.name}: ${score}${against}. Spent $${result.spentUsd.toFixed(4)}.` };
}
