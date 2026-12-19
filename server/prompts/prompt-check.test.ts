import { describe, expect, it } from "vitest";
import { promptTestInputSchema, type PromptTestResult } from "../../src/lib/api/schemas";
import { evaluatePromptCheck, promptCheckSpecSchema, promptCheckTest } from "./prompt-check";

const spec = promptCheckSpecSchema.parse({
  name: "capitals", model: "ollama/qwen3.5-2b", prompt: "Capital of {{input}}? Reply with the city alone.",
  examples: [{ input: "France", expected: "Paris" }, { input: "Peru", expected: "Lima" }], check: "exact", budgetUsd: 0.01, minPassRate: 0.9,
});
const variant = (index: number, passes: number, completed: number, extra: Partial<PromptTestResult["variants"][number]> = {}) =>
  ({ index, passes, completed, skipped: 0, low: null, high: null, costUsd: 0, medianMs: null, comparison: null, ...extra });
const result = (variants: PromptTestResult["variants"], extra: Partial<PromptTestResult> = {}): PromptTestResult =>
  ({ modelId: "ollama/qwen3.5-2b", providerId: "ollama", estimatedCostUsd: 0, spentUsd: 0, stoppedAtBudget: false, variants, items: [], summary: "", ...extra });

describe("prompt checks", () => {
  it("tests a lone prompt with no calls for its stand-in second version", () => {
    const test = promptTestInputSchema.parse(promptCheckTest(spec));
    expect(test.variants).toEqual([spec.prompt, spec.prompt]);
    expect(test.seen).toEqual([[], [0, 1]]);
  });

  it("passes at or above the floor, and fails below it or when examples did not run", () => {
    expect(evaluatePromptCheck(spec, result([variant(0, 2, 2), variant(1, 0, 0)]))).toEqual({
      passed: true, line: "ok   capitals: 2/2 on ollama/qwen3.5-2b. Spent $0.0000.",
    });
    expect(evaluatePromptCheck(spec, result([variant(0, 1, 2), variant(1, 0, 0)])).line)
      .toBe("FAIL capitals: 1/2 on ollama/qwen3.5-2b. pass rate 50% is below 90%.");
    expect(evaluatePromptCheck(spec, result([variant(0, 1, 1, { skipped: 1 }), variant(1, 0, 0)], { stoppedAtBudget: true })).passed).toBe(false);
    expect(evaluatePromptCheck(spec, result([variant(0, 0, 0), variant(1, 0, 0)])).line).toBe("FAIL capitals: no example completed.");
  });

  it("with a baseline, fails a prompt that is clearly worse even above the floor", () => {
    const withBaseline = { ...spec, baseline: "Capital of {{input}}?", minPassRate: 0.5 };
    expect(promptCheckTest(withBaseline).variants).toEqual(["Capital of {{input}}?", spec.prompt]);
    const worse = variant(1, 6, 10, { comparison: { wins: 0, losses: 4, pValue: 0.125, adjustedPValue: 0.04, verdict: "clearly-worse" } });
    expect(evaluatePromptCheck(withBaseline, result([variant(0, 10, 10), worse])).line)
      .toBe("FAIL capitals: 6/10 on ollama/qwen3.5-2b; against the baseline: clearly worse. it is clearly worse than the baseline.");
  });
});
