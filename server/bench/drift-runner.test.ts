import { describe, expect, it } from "vitest";
import { fixedClock } from "../core/clock";
import { picoFromUsd } from "../core/money";
import { buildSuite } from "./core/factory";
import { MemoryBenchStore } from "./core/memory";
import { runConfigSchema } from "./core/schemas";
import { BenchEngine, type BenchExecutor } from "./engine/engine";
import { createDriftRunner } from "./drift-runner";
import { DAY_MS } from "./drift";

async function setup() {
  const store = new MemoryBenchStore();
  const clock = fixedClock();
  const answer = "42";
  const executor: BenchExecutor = {
    execute: async () => ({
      output: answer, finishReason: "stop", servedModel: "a/b", endpointId: "p1/a/b", providerServed: "p1",
      ttfbMs: 1, totalMs: 2, tokensIn: 1, tokensOut: 1, costPico: 0,
    }),
  };
  const engine = new BenchEngine({
    store, clock, executor, versions: { catalogVersion: "c", gatewayVersion: "g", policyVersion: null }, stepItems: 20,
    delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  const { suite, tasks } = buildSuite({
    id: "suite", name: "Sums", source: "manual", now: 1,
    tasks: Array.from({ length: 12 }, (_, index) => ({
      messages: [{ role: "user" as const, content: `40 + ${index}?` }], scorer: { kind: "numeric" as const, tolerance: 0 }, expected: 42,
    })),
  });
  await store.insertSuite(suite, tasks);
  const source = await engine.createRun({
    suiteId: "suite",
    config: runConfigSchema.parse({ suiteId: "suite", candidates: [{ kind: "model", modelId: "a/b", providerId: "p1" }], budgetUsd: 1, concurrency: 1 }),
  });
  return { store, clock, engine, source };
}

describe("drift runner", () => {
  it("re-runs a schedule when due, drives the run to the end, and waits a full interval", async () => {
    const { store, clock, engine, source } = await setup();
    const runner = createDriftRunner({ store, engine, clock, dailyBudgetPico: picoFromUsd(0.05) });
    await store.saveDriftSchedule({ id: "d1", createdAt: 0, sourceRunId: source.id, everyHours: 24, budgetPico: picoFromUsd(0.02), nextAt: clock.now() });

    const first = await runner.tick();
    expect(first.started).toHaveLength(1);
    await runner.idle();
    const rerun = await store.getRun(first.started[0]!);
    expect(rerun?.status).toBe("completed");
    expect(rerun?.config.budgetUsd).toBe(0.02);
    expect((rerun?.summary as { candidates: Array<{ score: number }> }).candidates[0]?.score).toBe(1);

    expect((await runner.tick()).started).toEqual([]); // not due again yet
    clock.advance(DAY_MS);
    expect((await runner.tick()).started).toHaveLength(1);
    await runner.idle();
  });

  it("holds a due schedule when the last 24 hours used the daily budget", async () => {
    const { store, clock, engine, source } = await setup();
    const runner = createDriftRunner({ store, engine, clock, dailyBudgetPico: picoFromUsd(0.03) });
    await store.saveDriftSchedule({ id: "d1", createdAt: 0, sourceRunId: source.id, everyHours: 1, budgetPico: picoFromUsd(0.02), nextAt: clock.now() });
    expect((await runner.tick()).started).toHaveLength(1);
    await runner.idle();
    clock.advance(60 * 60 * 1000);
    expect(await runner.tick()).toEqual({ started: [], held: ["d1"] });
  });
});
