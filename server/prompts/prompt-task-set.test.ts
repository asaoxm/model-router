import { describe, expect, it } from "vitest";
import { bestVariant, taskSetFromPromptTest, taskSetName } from "./prompt-task-set";

const variant = (index: number, passes: number) => ({
  index, passes, completed: 4, skipped: 0, low: 0, high: 1, costUsd: 0, medianMs: 1, comparison: null,
});

describe("prompt test to task set", () => {
  it("picks the variant with the most passes, and the original on a tie", () => {
    expect(bestVariant({ variants: [variant(0, 1), variant(1, 4), variant(2, 3)] })).toBe(1);
    expect(bestVariant({ variants: [variant(0, 2), variant(1, 2)] })).toBe(0);
  });

  it("names the set from the prompt's first line and keeps it short", () => {
    expect(taskSetName("Reply with only the capital of {{input}}.\nNo prose.")).toBe("Prompt test: Reply with only the capital of ….");
    expect(taskSetName("  ")).toBe("Prompt test: My examples");
    const long = taskSetName("x".repeat(200));
    expect(long).toHaveLength(60);
    expect(long.endsWith("…")).toBe(true);
  });

  it("renders each example with the chosen variant and keeps the test's check", () => {
    const body = taskSetFromPromptTest({
      variants: ["Capital of {{input}}?", "Reply with only the capital of {{input}}."],
      examples: [{ input: "France", expected: "Paris" }, { input: "Japan", expected: "Tokyo" }],
      check: "contains",
    }, 1);
    expect(body.tasks).toEqual([
      { messages: [{ role: "user", content: "Reply with only the capital of France." }], expected: "Paris", category: "general",
        scorer: { kind: "contains", value: "Paris" }, meta: { from: "prompt-test", variant: 1 } },
      { messages: [{ role: "user", content: "Reply with only the capital of Japan." }], expected: "Tokyo", category: "general",
        scorer: { kind: "contains", value: "Tokyo" }, meta: { from: "prompt-test", variant: 1 } },
    ]);
    expect(body.description).toMatch(/^2 examples from a prompt test, using variant 2\./);
    expect(taskSetFromPromptTest({ variants: ["{{input}}"], examples: [{ input: "a", expected: "^a$" }], check: "regex" }, 0).tasks[0]!.scorer)
      .toEqual({ kind: "regex", pattern: "^a$" });
    expect(() => taskSetFromPromptTest({ variants: ["x"], examples: [], check: "exact" }, 3)).toThrow(RangeError);
  });

  it("keeps an AI-graded test's rubric on every task", () => {
    const body = taskSetFromPromptTest({
      variants: ["Explain {{input}} briefly."],
      examples: [{ input: "CORS", expected: "A browser rule for cross-origin requests" }],
      check: "judge",
      judge: { model: "openai/gpt-4o-mini", rubric: "helpfulness" },
    }, 0);
    expect(body.tasks[0]!.scorer).toEqual({ kind: "judge", rubricId: "helpfulness" });
    expect(body.description).toMatch(/judged correct against the expected answer by an AI grader\.$/);
  });
});
