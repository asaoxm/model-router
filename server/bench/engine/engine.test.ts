import { describe, expect, it } from "vitest";
import { fixedClock } from "../../core/clock";
import { picoFromUsd } from "../../core/money";
import { buildSuite } from "../core/factory";
import { MemoryBenchStore } from "../core/memory";
import { runConfigSchema, type Candidate, type RunConfig } from "../core/schemas";
import { BenchEngine, type BenchExecutor, type ExecResult } from "./engine";

const versions = { catalogVersion: "c1", gatewayVersion: "g1", policyVersion: null };

function makeSuite(count = 4) {
  return buildSuite({
    id: "suite",
    name: "Smoke",
    source: "manual",
    now: 1,
    tasks: Array.from({ length: count }, (_, index) => ({
      messages: [{ role: "user" as const, content: `what is 40 + ${index + 2}?` }],
      scorer: { kind: "numeric" as const, tolerance: 0 },
      expected: 42,
    })),
  });
}

function config(overrides: Partial<RunConfig> = {}): RunConfig {
  return runConfigSchema.parse({
    suiteId: "suite",
    candidates: [{ kind: "model", modelId: "a/b", providerId: "p1" }],
    budgetUsd: 0.01,
    concurrency: 1,
    perProviderConcurrency: 1,
    ...overrides,
  });
}

function result(overrides: Partial<ExecResult> = {}): ExecResult {
  return {
    output: "42",
    finishReason: "stop",
    servedModel: "a/b",
    endpointId: "p1/a/b",
    providerServed: "p1",
    ttfbMs: 100,
    totalMs: 400,
    tokensIn: 20,
    tokensOut: 5,
    costPico: 10,
    ...overrides,
  };
}

function setup(options: {
  executor: BenchExecutor;
  tasks?: number;
  config?: Partial<RunConfig>;
  stepItems?: number;
  concurrency?: number;
  perProviderConcurrency?: number;
}) {
  const store = new MemoryBenchStore();
  const clock = fixedClock();
  const engine = new BenchEngine({
    store,
    clock,
    executor: options.executor,
    versions,
    stepItems: options.stepItems ?? 20,
    concurrency: options.concurrency,
    perProviderConcurrency: options.perProviderConcurrency,
    // A real macrotask yield: a no-op delay would starve the executor when every
    // remaining item's provider is at its concurrency cap.
    delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  return { store, clock, engine, tasks: options.tasks ?? 4 };
}

async function prepared(options: Parameters<typeof setup>[0]) {
  const context = setup(options);
  const { suite, tasks } = makeSuite(options.tasks ?? 4);
  await context.store.insertSuite(suite, tasks);
  const run = await context.engine.createRun({ suiteId: "suite", config: config(options.config) });
  return { ...context, suite, tasks, run };
}

/** Step until the engine asks for finalization, then finalize like the API does. */
async function drain(engine: BenchEngine, runId: string) {
  let step = await engine.runStep(runId);
  for (let i = 0; i < 20 && !step.done; i++) {
    if (step.needsFinalize) {
      const run = await engine.finalize(runId);
      return { ...step, status: run.status, done: true, needsFinalize: false };
    }
    step = await engine.runStep(runId);
  }
  return step;
}

const ok: BenchExecutor = { execute: async () => result() };

describe("engine basics", () => {
  it("passes the run's local-thinking setting to every call, and keeps thinking on by default", async () => {
    for (const [setting, expected] of [[undefined, false], ["off", true], ["on", false]] as const) {
      const seen: Array<boolean | undefined> = [];
      const executor: BenchExecutor = { execute: async (input) => { seen.push(input.disableLocalThinking); return result(); } };
      const { engine, run } = await prepared({ executor, ...(setting ? { config: { localThinking: setting } } : {}) });
      expect(run.config.localThinking).toBe(setting ?? "on");
      await engine.start(run.id);
      await drain(engine, run.id);
      expect(seen).toHaveLength(4);
      expect(seen.every((value) => value === expected)).toBe(true);
    }
  });

  it("runs a benchmark to completion and scores every item once", async () => {
    const { engine, store, run } = await prepared({ executor: ok, stepItems: 2 });
    await engine.start(run.id);
    const first = await engine.runStep(run.id);
    expect(first.done).toBe(false);
    expect(first.executed).toBe(2);

    let step = first;
    for (let i = 0; i < 10 && !step.done; i++) {
      if (step.needsFinalize) {
        await engine.finalize(run.id);
        step = { ...step, status: "completed", done: true, needsFinalize: false };
        break;
      }
      step = await engine.runStep(run.id);
    }

    const items = await store.listRunItems(run.id);
    expect(items).toHaveLength(4);
    expect(items.every((item) => item.state === "done" && item.score === 1)).toBe(true);
    const finished = (await store.getRun(run.id))!;
    expect(finished.status).toBe("completed");
    expect(finished.spendPico).toBe(40);
    expect(finished.summary).toMatchObject({ tasks: 4, done: 4, failed: 0 });
    expect(finished.manifest?.configHash).toBeTruthy();
    expect(finished.manifest?.scorerVersion).toBe("2");
  });

  it("marks the run finalizing and computes the summary only on finalize", async () => {
    const { engine, store, run } = await prepared({ executor: ok, stepItems: 2 });
    await expect(engine.finalize(run.id)).rejects.toThrow("Cannot finalize a ready run");
    await engine.start(run.id);
    await engine.runStep(run.id);
    await engine.runStep(run.id);

    // The step that finds no work must not pay for the bootstrap resampling.
    const idle = await engine.runStep(run.id);
    expect(idle).toMatchObject({ status: "finalizing", done: false, needsFinalize: true });
    const pending = (await store.getRun(run.id))!;
    expect(pending.status).toBe("finalizing");
    expect(pending.summary).toBeNull();
    // A repeated step keeps advertising the pending finalize instead of redoing work.
    expect((await engine.runStep(run.id)).needsFinalize).toBe(true);

    const finished = await engine.finalize(run.id);
    expect(finished.status).toBe("completed");
    expect(finished.finishedAt).toBeTruthy();
    expect(finished.summary).toMatchObject({ tasks: 4, done: 4, failed: 0 });
    expect(finished.manifest?.configHash).toBeTruthy();
    // Idempotent: a retried finalize returns the cached result.
    expect(await engine.finalize(run.id)).toEqual(finished);
  });

  it("respects the step item limit (the Workers subrequest budget)", async () => {
    const { engine, run } = await prepared({ executor: ok, stepItems: 2 });
    await engine.start(run.id);
    expect((await engine.runStep(run.id)).executed).toBe(2);
    expect((await engine.runStep(run.id)).executed).toBe(2);
  });

  it("resumes after a crash without duplicating or losing items", async () => {
    const { engine, store, run } = await prepared({ executor: ok, stepItems: 3 });
    await engine.start(run.id);
    await engine.runStep(run.id);

    // Simulate a crash: a brand-new engine over the same store.
    const restarted = new BenchEngine({
      store,
      clock: fixedClock(2),
      executor: ok,
      versions,
      stepItems: 3,
      concurrency: 1,
      delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
    const step = await drain(restarted, run.id);
    expect(step.done).toBe(true);

    const items = await store.listRunItems(run.id);
    expect(items).toHaveLength(4);
    expect(new Set(items.map((item) => item.id)).size).toBe(4);
    expect(items.filter((item) => item.state === "done")).toHaveLength(4);
    expect((await store.getRun(run.id))!.status).toBe("completed");
  });
});

describe("budget", () => {
  it("reserves funds before concurrent calls and stays below the cap", async () => {
    const { engine, store, run } = await prepared({
      executor: {
        reservesSpend: true,
        execute: async ({ reserveSpend }) => {
          const settle = await reserveSpend!(1_000);
          if (!settle) return result({ costPico: 0, error: { code: "budget_exhausted", message: "Budget exhausted" } });
          await settle(1_000);
          return result({ costPico: 1_000 });
        },
      },
      config: { budgetUsd: 2_500 / 1_000_000_000_000 },
      concurrency: 4,
      perProviderConcurrency: 4,
      stepItems: 10,
    });
    expect(picoFromUsd(run.config.budgetUsd)).toBe(2_500);
    await engine.start(run.id);
    const step = await engine.runStep(run.id);

    expect(step.needsFinalize).toBe(true);
    expect(step.stoppedAtBudget).toBe(true);
    expect((await store.getRun(run.id))!.summary).toBeNull();
    await engine.finalize(run.id);
    const items = await store.listRunItems(run.id);
    expect(items.filter((item) => item.state === "done")).toHaveLength(2);
    expect(items.filter((item) => item.state === "skipped")).toHaveLength(2);
    const finished = (await store.getRun(run.id))!;
    expect(finished.spendPico).toBe(2_000);
    expect(finished.stoppedAtBudget).toBe(true);
    expect(finished.summary).toMatchObject({ stoppedAtBudget: true, skipped: 2 });
  });

  it("refuses to create a run without a spending limit", () => {
    expect(() => config({ budgetUsd: 0 })).toThrow();
  });
});

describe("fair comparison", () => {
  it("passes pinProvider and does not fall back when pinned", async () => {
    const calls: boolean[] = [];
    const fakeGateway: BenchExecutor = {
      execute: async (request) => {
        calls.push(request.pinProvider);
        if (request.pinProvider) {
          // A pinned request may only use the requested provider, so a failure
          // is final even though another provider could have answered.
          return { ...result(), error: { code: "upstream_error", message: "primary failed" } };
        }
        return result({ servedModel: "other/provider-model", providerServed: "p2" });
      },
    };
    const { engine, store, run } = await prepared({ executor: fakeGateway });
    await engine.start(run.id);
    await engine.runStep(run.id);
    const items = await store.listRunItems(run.id);
    expect(calls.every((pin) => pin === true)).toBe(true);
    expect(items.every((item) => item.state === "failed")).toBe(true);

    const unpinned = await prepared({ executor: fakeGateway, config: { pinProvider: false } });
    await unpinned.engine.start(unpinned.run.id);
    await unpinned.engine.runStep(unpinned.run.id);
    const unpinnedItems = await unpinned.store.listRunItems(unpinned.run.id);
    expect(unpinnedItems.every((item) => item.state === "done")).toBe(true);
    expect(unpinnedItems[0]!.servedModel).toBe("other/provider-model");
  });

  it("caps concurrency per provider", async () => {
    const candidates: Candidate[] = [
      { kind: "model", modelId: "a/one", providerId: "p1" },
      { kind: "model", modelId: "a/two", providerId: "p2" },
    ];
    const active = new Map<string, number>();
    const maxActive = new Map<string, number>();
    let globalActive = 0;
    let globalMax = 0;
    const slow: BenchExecutor = {
      execute: async (request) => {
        const provider = request.providerId ?? "?";
        active.set(provider, (active.get(provider) ?? 0) + 1);
        globalActive++;
        maxActive.set(provider, Math.max(maxActive.get(provider) ?? 0, active.get(provider)!));
        globalMax = Math.max(globalMax, globalActive);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active.set(provider, active.get(provider)! - 1);
        globalActive--;
        return result();
      },
    };
    const { engine, run } = await prepared({
      executor: slow,
      config: { candidates },
      concurrency: 4,
      perProviderConcurrency: 1,
      tasks: 3,
    });
    await engine.start(run.id);
    await engine.runStep(run.id);
    expect([...maxActive.values()].every((value) => value <= 1)).toBe(true);
    expect(globalMax).toBeGreaterThan(1);
  });

  it("retries transient failures up to the attempt cap", async () => {
    const attempts = new Map<string, number>();
    const flaky: BenchExecutor = {
      execute: async (request) => {
        const count = (attempts.get(request.benchItemId) ?? 0) + 1;
        attempts.set(request.benchItemId, count);
        if (count < 3) return { ...result(), error: { code: "rate_limit_exceeded", message: "429", retryable: true } };
        return result();
      },
    };
    const { engine, store, run } = await prepared({ executor: flaky, config: { maxTokens: 10 } });
    await engine.start(run.id);
    const step = await drain(engine, run.id);
    expect(step.done).toBe(true);
    const items = await store.listRunItems(run.id);
    expect(items.every((item) => item.state === "done")).toBe(true);
    expect(items.every((item) => item.attempts === 3)).toBe(true);
  });
});

describe("control", () => {
  it("pauses, resumes, cancels and clones", async () => {
    const { engine, store, run } = await prepared({ executor: ok, stepItems: 2 });
    await engine.start(run.id);
    await engine.runStep(run.id);

    await engine.pause(run.id);
    expect((await engine.runStep(run.id)).executed).toBe(0);
    await engine.resume(run.id);
    expect((await engine.runStep(run.id)).executed).toBe(2);

    const cloned = await engine.clone(run.id);
    expect(cloned.id).not.toBe(run.id);
    expect(cloned.status).toBe("ready");
    expect(cloned.config).toEqual(run.config);

    await engine.start(cloned.id);
    await engine.cancel(cloned.id);
    const cancelled = (await store.getRun(cloned.id))!;
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.summary).toBeTruthy();
  });

  it("cancels pending work without touching finished items", async () => {
    const { engine, store, run } = await prepared({ executor: ok });
    await engine.start(run.id);
    await engine.runStep(run.id);
    await engine.cancel(run.id);
    const items = await store.listRunItems(run.id);
    expect(items.filter((item) => item.state === "done")).toHaveLength(4);
    expect(items.filter((item) => item.state === "skipped")).toHaveLength(0);
  });
});

describe("estimate", () => {
  it("computes a deterministic estimate from price and token estimates", async () => {
    const { engine, run } = await prepared({ executor: ok, config: { maxTokens: 100 } });
    const estimate = await engine.estimate(run.id, () => ({ promptPico: 1_000_000, completionPico: 2_000_000 }));
    // 4 tasks, prompt text is short: ceil(len/4) + 16 tokens, 100 output tokens.
    expect(estimate.tasks).toBe(4);
    expect(estimate.items).toBe(4);
    expect(estimate.estimatedUsd).toBeGreaterThan(0);
    expect(estimate.caveats[0]).toContain("estimate");
  });
});
