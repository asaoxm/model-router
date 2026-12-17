import { describe, expect, it } from "vitest";
import type { BenchItem, BenchTask, RunConfig } from "./core/schemas";
import { judgeRunPairs } from "./pairwise";

const config: RunConfig = {
  suiteId: "s",
  sampleSeed: 0,
  candidates: [
    { kind: "model", modelId: "a/first" },
    { kind: "model", modelId: "b/second" },
  ],
  pinProvider: true,
  temperature: 0,
  maxTokens: 100,
  localThinking: "on" as const,
  repeats: 1,
  concurrency: 1,
  perProviderConcurrency: 1,
  budgetUsd: 1,
  mode: "pairwise",
  judge: { model: "judge/model", rubricId: "correctness", allowCandidateJudge: false },
};

function task(id: string): BenchTask {
  return {
    id,
    suiteId: "s",
    index: 0,
    category: "general",
    messages: [{ role: "user", content: "q" }],
    scorer: { kind: "none" },
  };
}

function item(
  taskId: string,
  candidate: "first" | "second",
  overrides: Partial<BenchItem> = {},
): BenchItem {
  return {
    id: `${taskId}:${candidate}`,
    runId: "r1",
    taskId,
    candidateKey: candidate === "first" ? "model:a/first" : "model:b/second",
    candidate: { kind: "model", modelId: candidate === "first" ? "a/first" : "b/second" },
    repeatIdx: 0,
    state: "done",
    leasedUntil: null,
    attempts: 1,
    output: `${candidate} answer for ${taskId}`,
    score: 1,
    scoreDetail: null,
    finishReason: "stop",
    endpointId: null,
    providerServed: null,
    servedModel: null,
    ttfbMs: 10,
    totalMs: 20,
    tokensIn: 5,
    tokensOut: 5,
    costPico: 0,
    judgeCostPico: 0,
    error: null,
    requestLogId: null,
    ...overrides,
  };
}

describe("pairwise run judging", () => {
  it("judges only tasks both candidates completed and tallies verdicts", async () => {
    const tasks = [task("t1"), task("t2"), task("t3")];
    const items = [
      item("t1", "first"),
      item("t1", "second"),
      item("t2", "first"),
      item("t2", "second"),
      // t3 only has one side, so it cannot be judged.
      item("t3", "first"),
    ];
    const seen: string[] = [];
    const result = await judgeRunPairs({
      config,
      tasks,
      items,
      judge: async (input) => {
        seen.push(input.task.id);
        expect(input.judgeModel).toBe("judge/model");
        // The first candidate's answer wins t1, the second's wins t2.
        return { outcome: input.task.id === "t1" ? "first" : "second", costPico: 12 };
      },
    });

    expect(seen.sort()).toEqual(["t1", "t2"]);
    expect(result.summary).toMatchObject({
      firstWins: 1,
      secondWins: 1,
      ties: 0,
      judged: 2,
      errors: 0,
      first: { key: "model:a/first", label: "a/first" },
      second: { key: "model:b/second", label: "b/second" },
    });
    expect(result.summary.pValue).toBe(1);
    expect(result.costPico).toBe(24);
  });

  it("counts judge failures and ignores repeated or empty outputs", async () => {
    const result = await judgeRunPairs({
      config,
      tasks: [task("t1"), task("t2"), task("t3")],
      items: [
        item("t1", "first"),
        item("t1", "second"),
        item("t2", "first"),
        item("t2", "second"),
        item("t3", "first"),
        item("t3", "second", { output: null }),
        // A second repeat is not a separate pair.
        item("t1", "first", { repeatIdx: 1 }),
      ],
      judge: async (input) => {
        if (input.task.id === "t2") throw new Error("grader timeout");
        return { outcome: "tie", costPico: 5 };
      },
    });

    expect(result.summary).toMatchObject({ ties: 1, judged: 1, errors: 1 });
    expect(result.costPico).toBe(5);
  });

  it("refuses a config without two candidates", async () => {
    await expect(
      judgeRunPairs({
        config: { ...config, candidates: [{ kind: "model", modelId: "a/only" }] },
        tasks: [],
        items: [],
        judge: async () => ({ outcome: "tie", costPico: 0 }),
      }),
    ).rejects.toThrow("exactly two candidates");
  });
});

describe("pairwise run mode", () => {
  it("judges at finalization, caches the verdict in the summary and charges the grader", async () => {
    const { fixedClock } = await import("../core/clock");
    const { buildSuite } = await import("./core/factory");
    const { MemoryBenchStore } = await import("./core/memory");
    const { BenchEngine } = await import("./engine/engine");
    const clock = fixedClock(1_700_000_000_000);
    const store = new MemoryBenchStore();
    const { suite, tasks } = buildSuite({
      name: "Head to head",
      source: "manual",
      now: clock.now(),
      tasks: [0, 1].map((index) => ({
        messages: [{ role: "user" as const, content: `q${index}` }],
        category: "general" as const,
        scorer: { kind: "none" as const },
      })),
    });
    await store.insertSuite(suite, tasks);

    const engine = new BenchEngine({
      store,
      clock,
      versions: { catalogVersion: "cat", gatewayVersion: "test", policyVersion: null },
      executor: {
        execute: async (request) => ({
          output: request.candidate.kind === "model" ? request.candidate.modelId : "router",
          finishReason: "stop",
          servedModel: "served",
          ttfbMs: 1,
          totalMs: 2,
          tokensIn: 1,
          tokensOut: 1,
          costPico: 10,
        }),
      },
      pairwiseJudge: async (input) => ({
        outcome: input.task.id === tasks[0]!.id ? "first" : "second",
        costPico: 7,
      }),
    });

    const run = await engine.createRun({
      suiteId: suite.id,
      config: { ...config, suiteId: suite.id },
    });
    await engine.start(run.id);
    let step = await engine.runStep(run.id);
    if (!step.needsFinalize) step = await engine.runStep(run.id);
    expect(step.needsFinalize).toBe(true);
    const finalized = await engine.finalize(run.id);

    const summary = finalized.summary as { pairwise?: { firstWins: number; secondWins: number; judged: number } };
    expect(summary.pairwise).toMatchObject({ firstWins: 1, secondWins: 1, judged: 2 });
    // 4 items x 10 pico + 2 judged tasks x 7 pico.
    expect(finalized.spendPico).toBe(54);
    expect(finalized.status).toBe("completed");
  });
});

describe("pairwise judging budget", () => {
  it("stops judging when the remaining limit is used up and counts the rest as skipped", async () => {
    const tasks = [task("t1"), task("t2")];
    const items = tasks.flatMap((entry) => [item(entry.id, "first"), item(entry.id, "second")]);
    const result = await judgeRunPairs({
      config,
      tasks,
      items,
      maxCostPico: 10,
      judge: async () => ({ outcome: "first", costPico: 12 }),
    });

    // The first verdict costs 12; the next task is skipped instead of overspending.
    expect(result.costPico).toBe(12);
    expect(result.summary).toMatchObject({ judged: 1, skipped: 1, firstWins: 1 });
  });
});

describe("pairwise judging chunks", () => {
  it("produces a bounded batch, reports the remainder, and resumes from stored verdicts", async () => {
    const tasks = [task("t1"), task("t2"), task("t3")];
    const items = tasks.flatMap((entry) => [item(entry.id, "first"), item(entry.id, "second")]);
    let calls = 0;
    const judge = async () => {
      calls++;
      return { outcome: "first" as const, costPico: 4 };
    };

    const first = await judgeRunPairs({ config, tasks, items, judge, maxTasks: 2 });
    expect(first.verdicts).toHaveLength(2);
    expect(first.pending).toBe(1);
    expect(calls).toBe(2);

    const second = await judgeRunPairs({
      config,
      tasks,
      items,
      judge,
      maxTasks: 2,
      existing: [...first.verdicts],
    });
    expect(second.verdicts.map((verdict) => verdict.taskId)).toEqual(["t3"]);
    expect(second.pending).toBe(0);
    expect(second.summary).toMatchObject({ firstWins: 3, judged: 3 });
    expect(calls).toBe(3);
  });
});

describe("chunked finalize", () => {
  it("judges one chunk per call and resumes without grading a task twice", async () => {
    const { fixedClock } = await import("../core/clock");
    const { buildSuite } = await import("./core/factory");
    const { MemoryBenchStore } = await import("./core/memory");
    const { BenchEngine } = await import("./engine/engine");
    const clock = fixedClock(1_700_000_000_000);
    const store = new MemoryBenchStore();
    const { suite, tasks } = buildSuite({
      name: "Chunked head to head",
      source: "manual",
      now: clock.now(),
      tasks: [0, 1].map((index) => ({
        messages: [{ role: "user" as const, content: `q${index}` }],
        category: "general" as const,
        scorer: { kind: "none" as const },
      })),
    });
    await store.insertSuite(suite, tasks);

    const judgedTasks: string[] = [];
    const engine = new BenchEngine({
      store,
      clock,
      versions: { catalogVersion: "cat", gatewayVersion: "test", policyVersion: null },
      pairwiseJudgeTasks: 1,
      executor: {
        execute: async (request) => ({
          output: request.candidate.kind === "model" ? request.candidate.modelId : "router",
          finishReason: "stop",
          servedModel: "served",
          ttfbMs: 1,
          totalMs: 2,
          tokensIn: 1,
          tokensOut: 1,
          costPico: 10,
        }),
      },
      pairwiseJudge: async (input) => {
        judgedTasks.push(input.task.id);
        return { outcome: "tie", costPico: 7 };
      },
    });

    const run = await engine.createRun({ suiteId: suite.id, config: { ...config, suiteId: suite.id } });
    await engine.start(run.id);
    let step = await engine.runStep(run.id);
    if (!step.needsFinalize) step = await engine.runStep(run.id);
    expect(step.needsFinalize).toBe(true);

    const first = await engine.finalize(run.id);
    expect(first.status).toBe("finalizing");
    expect(first.spendPico).toBe(47);

    const second = await engine.finalize(run.id);
    expect(second.status).toBe("completed");
    expect(second.spendPico).toBe(54);
    expect((second.summary as { pairwise?: { judged: number } }).pairwise?.judged).toBe(2);
    expect(judgedTasks).toHaveLength(2);
    expect(new Set(judgedTasks).size).toBe(2);
    expect((await store.listJudgments(run.id)).filter((entry) => entry.id.startsWith("pair:"))).toHaveLength(2);
  });
});
