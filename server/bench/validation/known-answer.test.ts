import { describe, expect, it } from "vitest";
import { fixedClock } from "../../core/clock";
import { buildSuite } from "../core/factory";
import { MemoryBenchStore } from "../core/memory";
import type { BenchMessage, Candidate, RunConfig } from "../core/schemas";
import { BenchEngine, type BenchExecutor } from "../engine/engine";
import { resolveEnergyTable } from "../stats/energy";

const clock = fixedClock(1_700_000_000_000);
const versions = { catalogVersion: "cat", gatewayVersion: "test", policyVersion: null };

/**
 * Three of four tasks are correct for model A, one of four for B, at fixed
 * prices. Every expected number below is arithmetic, not a snapshot.
 */
const executor: BenchExecutor = {
  execute: async (request) => {
    const prompt = request.messages[0]?.content ?? "";
    const index = Number(prompt.replace("q", ""));
    const correctIndex = request.candidate.kind === "model" && request.candidate.modelId === "a/strong" ? 3 : 1;
    const cost = request.candidate.kind === "model" && request.candidate.modelId === "a/strong" ? 10 : 5;
    const output = index < correctIndex ? "1" : "0";
    return {
      output,
      finishReason: "stop",
      servedModel: request.candidate.kind === "model" ? request.candidate.modelId : "a/strong",
      endpointId: "p1",
      providerServed: "p1",
      ttfbMs: 10,
      totalMs: 20,
      tokensIn: 100,
      tokensOut: 50,
      costPico: cost,
    };
  },
};

function messages(prompt: string): BenchMessage[] {
  return [{ role: "user", content: prompt }];
}

async function runFixture(taskScorer: "exact" | "judge" = "exact") {
  const suiteStore = new MemoryBenchStore();
  const { suite, tasks } = buildSuite({
    name: "Known answers",
    source: "manual",
    now: clock.now(),
    tasks: [0, 1, 2, 3].map((index) => ({
      messages: messages(`q${index}`),
      category: "math" as const,
      scorer: taskScorer === "exact" ? ({ kind: "exact" } as const) : ({ kind: "judge", rubricId: "correctness" } as const),
      expected: "1",
    })),
  });
  await suiteStore.insertSuite(suite, tasks);

  const candidates: Candidate[] = [
    { kind: "model", modelId: "a/strong", providerId: "p1" },
    { kind: "model", modelId: "a/weak", providerId: "p1" },
  ];
  const config: RunConfig = {
    suiteId: suite.id,
    sampleSeed: 0,
    candidates,
    pinProvider: true,
    temperature: 0,
    maxTokens: 16,
    localThinking: "on" as const,
    repeats: 1,
    concurrency: 1,
    perProviderConcurrency: 1,
    budgetUsd: 1,
    mode: "score",
    ...(taskScorer === "judge"
      ? { judge: { model: "judge/model", rubricId: "correctness", allowCandidateJudge: false } }
      : {}),
  };

  const engine = new BenchEngine({
    store: suiteStore,
    clock,
    executor,
    versions,
    delay: async () => {},
    stepItems: 20,
    sizeClassForModel: () => "large",
    energyTable: resolveEnergyTable({ version: "site-v2", whPer1kTokens: { large: 1 } }),
    ...(taskScorer === "judge"
      ? {
          judge: async (): Promise<{ score: number; rationale: string; costPico: number; judgeModel: string }> => ({
            score: 5,
            rationale: "Correct.",
            costPico: 42,
            judgeModel: "judge/model",
          }),
        }
      : {}),
  });

  const created = await engine.createRun({ suiteId: suite.id, config });
  await engine.start(created.id);
  let step = await engine.runStep(created.id);
  while (!step.needsFinalize) step = await engine.runStep(created.id);
  const finalized = await engine.finalize(created.id);
  return { engine, store: suiteStore, run: finalized };
}

describe("known-answer benchmark", () => {
  it("reports the hand-computed accuracy and cost per candidate", async () => {
    const { run } = await runFixture();
    const summary = run.summary as {
      candidates: {
        candidateKey: string;
        score: number;
        passRate: number;
        correctCount: number;
        costPico: number;
        energyWhEstimate: number;
      }[];
      energy: { tableVersion: string };
    };

    const strong = summary.candidates.find((candidate) => candidate.candidateKey === "model:a/strong")!;
    const weak = summary.candidates.find((candidate) => candidate.candidateKey === "model:a/weak")!;

    expect(strong.score).toBeCloseTo(0.75, 10);
    expect(strong.passRate).toBeCloseTo(0.75, 10);
    expect(strong.correctCount).toBe(3);
    expect(strong.costPico).toBe(40);
    expect(weak.score).toBeCloseTo(0.25, 10);
    expect(weak.correctCount).toBe(1);
    expect(weak.costPico).toBe(20);

    // 150 tokens per item at 1 Wh per 1k tokens, for each of four items: 0.6 Wh.
    expect(strong.energyWhEstimate).toBeCloseTo(0.6, 10);
    expect(summary.energy.tableVersion).toBe("site-v2");
    expect(run.manifest?.energyTableVersion).toBe("site-v2");
  });

  it("adds the grader's cost to the item and saves the judgment", async () => {
    const { run, store } = await runFixture("judge");
    const items = await store.listRunItems(run.id);
    const first = items[0]!;
    expect(first.score).toBe(1);
    expect(first.judgeCostPico).toBe(42);
    expect((first.scoreDetail as { rationale?: string }).rationale).toBe("Correct.");
    const summary = run.summary as { candidates: { costPico: number }[] };
    // Four graded items per candidate: 4 * (10 or 5) + 4 * 42.
    expect(summary.candidates[0]!.costPico).toBe(4 * 10 + 4 * 42);
  });
});
