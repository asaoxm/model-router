/**
 * Turns a prompt test into a benchmark task set, so the winning prompt can be
 * run across models on the user's own examples. Pure and portable.
 */
import type { PromptTestResult } from "../../src/lib/api/schemas";
import { renderVariant, scorerFor, type ParsedPromptTest } from "./prompt-test";

const NAME_LIMIT = 60;

/** The variant with the most passes. A tie keeps the earlier one, so the original wins ties. */
export function bestVariant(result: Pick<PromptTestResult, "variants">): number {
  let best = 0;
  for (const variant of result.variants) {
    if (variant.passes > (result.variants[best]?.passes ?? -1)) best = variant.index;
  }
  return best;
}

export function taskSetName(variant: string): string {
  const firstLine = variant.trim().split(/\r?\n/)[0]?.replace(/\{\{\s*input\s*\}\}/g, "…").trim() || "My examples";
  const name = `Prompt test: ${firstLine}`;
  return name.length <= NAME_LIMIT ? name : `${name.slice(0, NAME_LIMIT - 1).trimEnd()}…`;
}

/** The body for `POST /admin/api/bench/suites`: one task per example, scored the way the test scored it. */
/** Checks a task set can carry. Benchmarks only accept an AI grader in head-to-head mode, so "judge" is left out. */
export type TaskSetCheck = Exclude<ParsedPromptTest["check"], "judge">;

export function canSaveAsTaskSet(check: ParsedPromptTest["check"]): check is TaskSetCheck {
  return check !== "judge";
}

export function taskSetFromPromptTest(
  input: Pick<ParsedPromptTest, "variants" | "examples"> & { check: TaskSetCheck },
  variantIndex: number,
) {
  const variant = input.variants[variantIndex];
  if (variant === undefined) throw new RangeError(`No variant ${variantIndex + 1}.`);
  return {
    name: taskSetName(variant),
    description: `${input.examples.length} examples from a prompt test, using variant ${variantIndex + 1}. `
      + `An answer passes when it ${input.check === "contains" ? "contains" : input.check === "exact" ? "exactly matches" : "matches the pattern of"} the expected answer.`,
    source: "manual" as const,
    tasks: input.examples.map((example) => ({
      messages: [{ role: "user" as const, content: renderVariant(variant, example.input) }],
      expected: example.expected,
      category: "general" as const,
      scorer: scorerFor(input.check, example.expected).spec,
      meta: { from: "prompt-test", variant: variantIndex },
    })),
  };
}
