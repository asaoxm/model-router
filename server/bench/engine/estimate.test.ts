import { describe, expect, it } from "vitest";
import { fixedClock } from "../../core/clock";
import { buildSuite } from "../core/factory";
import type { RunConfig } from "../core/schemas";
import { estimateRun } from "./estimate";

const clock = fixedClock(1_700_000_000_000);
const pricing = { promptPico: 1, completionPico: 1 };
const judgePricing = { promptPico: 2, completionPico: 3 };

function config(overrides: Partial<RunConfig> = {}): RunConfig {
  return {
    suiteId: "s",
    sampleSeed: 0,
    candidates: [
      { kind: "model", modelId: "a/first" },
      { kind: "model", modelId: "b/second" },
    ],
    pinProvider: true,
    temperature: 0,
    maxTokens: 10,
    localThinking: "on" as const,
    repeats: 1,
    concurrency: 1,
    perProviderConcurrency: 1,
    budgetUsd: 1,
    mode: "score",
    ...overrides,
  };
}

const { tasks } = buildSuite({
  name: "Estimate",
  source: "manual",
  now: clock.now(),
  tasks: [0, 1].map((index) => ({
    messages: [{ role: "user" as const, content: `q${index}` }],
    category: "general" as const,
    scorer: { kind: "none" as const },
  })),
});

function estimate(runConfig: RunConfig) {
  return estimateRun({
    tasks,
    config: runConfig,
    pricing: () => pricing,
    tokenEstimate: () => 10,
    judgePricing,
  });
}

describe("run estimate", () => {
  it("prices both grader calls per task in a head-to-head run", () => {
    const result = estimate(
      config({ mode: "pairwise", judge: { model: "judge/model", rubricId: "correctness", allowCandidateJudge: false } }),
    );

    // 2 tasks x 2 candidates x (10 prompt + 10 max output) = 80 pico.
    expect(result.costPico - result.judgeCostPico).toBe(80);
    // 2 tasks x 2 presentation orders x (2 * 510 + 3 * 512) = 10,224 pico.
    expect(result.judgeCostPico).toBe(10_224);
    expect(result.costPico).toBe(10_304);
  });

  it("charges no grader cost in a score run whose tasks are not judge-scored", () => {
    const result = estimate(
      config({ judge: { model: "judge/model", rubricId: "correctness", allowCandidateJudge: false } }),
    );
    expect(result.judgeCostPico).toBe(0);
    expect(result.costPico).toBe(80);
  });

  it("prices a pinned candidate at its provider, not at the model's cheapest endpoint", () => {
    const seen: Array<[string, string | undefined]> = [];
    const lookup = (modelId: string, providerId?: string) => {
      seen.push([modelId, providerId]);
      return providerId === "groq" ? { promptPico: 5, completionPico: 5 } : { promptPico: 0, completionPico: 0 };
    };
    const candidates = [{ kind: "model" as const, modelId: "openai/gpt-oss-20b", providerId: "groq" }];
    const pinned = estimateRun({ tasks, config: config({ candidates }), pricing: lookup, tokenEstimate: () => 10 });
    // 2 tasks x (10 prompt + 10 max output) x 5 pico.
    expect(pinned.costPico).toBe(200);
    const unpinned = estimateRun({ tasks, config: config({ candidates, pinProvider: false }), pricing: lookup, tokenEstimate: () => 10 });
    expect(unpinned.costPico).toBe(0);
    expect(seen).toEqual([["openai/gpt-oss-20b", "groq"], ["openai/gpt-oss-20b", undefined]]);
  });
});
