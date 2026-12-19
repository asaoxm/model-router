import { describe, expect, it, vi } from "vitest";
import type { BenchExecutor } from "../bench/engine/engine";
import { picoPerTokenFromPerMTok } from "../core/money";
import { runCarryOver } from "./prompt-carry-over";
import type { PromptTestEndpoint } from "./prompt-test";

const free: PromptTestEndpoint = { providerId: "ollama", pricing: { promptPico: 0, completionPico: 0 }, contextLength: 32_768 };
const examples = Array.from({ length: 8 }, (_, index) => ({ input: `Country ${index}`, expected: `City ${index}` }));
const base = {
  original: "Answer: {{input}}", version: "Reply with the city. {{input}}", examples, check: "contains" as const, maxTokens: 64, budgetUsd: 1,
};

/** "good" follows the version; "same" fails both; "echo" passes both. */
function executor(): BenchExecutor & { execute: ReturnType<typeof vi.fn> } {
  const execute = vi.fn<BenchExecutor["execute"]>(async (request) => {
    const content = request.messages[0]!.content;
    const city = `City ${/Country (\d+)/.exec(content)?.[1]}`;
    const model = request.candidate.kind === "model" ? request.candidate.modelId : "";
    const output = model === "echo" ? city : model === "good" && content.startsWith("Reply") ? city : "Not sure.";
    return { output, finishReason: "stop", servedModel: model, ttfbMs: 1, totalMs: 1, tokensIn: 1, tokensOut: 1, costPico: 0 };
  });
  return { execute };
}

describe("does a winning version carry over", () => {
  it("tests each model, corrects across them, and explains models that could not run", async () => {
    const result = await runCarryOver({ ...base, models: ["good", "same", "missing"] }, {
      executor: executor(),
      endpointFor: (model) => (model === "missing" ? "Not run: no ready provider serves missing." : free),
    });
    expect(result.rows.map((row) => [row.modelId, row.comparison?.verdict ?? null, row.note])).toEqual([
      ["good", "clearly-better", null],
      ["same", "no-clear-difference", null],
      ["missing", null, "Not run: no ready provider serves missing."],
    ]);
    // 8 against 0 is p = 0.0078; Holm over the two models that ran doubles it.
    expect(result.rows[0]!.comparison!.adjustedPValue).toBeCloseTo(0.015625);
    expect(result.rows[0]).toMatchObject({ original: { passes: 0, completed: 8 }, version: { passes: 8, completed: 8 } });
    expect(result.summary).toBe("The version was clearly better on 1 model, and showed no clear difference on 1 model, of 2 models tested.");
  });

  it("shares one spending limit, and stops when too little is left for the next model", async () => {
    const priced: PromptTestEndpoint = {
      providerId: "paid", pricing: { promptPico: picoPerTokenFromPerMTok(1_000), completionPico: picoPerTokenFromPerMTok(1_000) }, contextLength: 4_096,
    };
    const run = executor();
    const result = await runCarryOver({ ...base, models: ["echo", "good"], budgetUsd: 0.0001 }, { executor: run, endpointFor: () => priced });
    expect(run.execute).not.toHaveBeenCalled();
    expect(result.stoppedAtBudget).toBe(true);
    expect(result.rows.map((row) => row.note)).toEqual([
      "Not run: too little of the spending limit was left for this model.", "Not run: the spending limit was reached.",
    ]);
    expect(result.summary).toMatch(/No model ran\. The spending limit was too small\./);
  });

  it("does not score the version on examples it was built from", async () => {
    const result = await runCarryOver({ ...base, models: ["good"], seen: [0, 1] }, { executor: executor(), endpointFor: () => free });
    expect(result.rows[0]!.version).toEqual({ passes: 6, completed: 6 });
  });
});
