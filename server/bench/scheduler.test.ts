import { describe, expect, it } from "vitest";
import type { BenchRun } from "./core/schemas";
import type { StepResult } from "./engine/engine";
import { ClientDrivenScheduler, InProcessScheduler, QueueScheduler, createScheduler } from "./scheduler";

function step(overrides: Partial<StepResult>): StepResult {
  return {
    executed: 0,
    status: "running",
    done: false,
    needsFinalize: false,
    spendPico: 0,
    stoppedAtBudget: false,
    ...overrides,
  };
}

function run(overrides: Partial<BenchRun> = {}): BenchRun {
  return {
    id: "r1",
    suiteId: "s",
    suiteName: "Suite",
    status: "completed",
    config: {
      suiteId: "s",
      sampleSeed: 0,
      candidates: [{ kind: "model", modelId: "a/b" }],
      pinProvider: true,
      temperature: 0,
      maxTokens: 100,
      localThinking: "on" as const,
      repeats: 1,
      concurrency: 1,
      perProviderConcurrency: 1,
      budgetUsd: 1,
      mode: "score",
    },
    manifest: null,
    summary: null,
    spendPico: 0,
    stoppedAtBudget: false,
    createdAt: 0,
    startedAt: null,
    finishedAt: null,
    error: null,
    ...overrides,
  };
}

describe("in-process scheduler", () => {
  it("steps until the engine says finalize, then finalizes once", async () => {
    let steps = 0;
    let finalized = 0;
    const engine = {
      runStep: async () => {
        steps++;
        return steps < 3 ? step({ executed: 1 }) : step({ status: "finalizing", needsFinalize: true });
      },
      finalize: async () => {
        finalized++;
        return run();
      },
    };
    const scheduler = new InProcessScheduler(engine);
    await scheduler.kick("r1");
    await scheduler.drain();
    expect(steps).toBe(3);
    expect(finalized).toBe(1);
  });

  it("stops when the run leaves the running state", async () => {
    let steps = 0;
    const engine = {
      runStep: async () => {
        steps++;
        return step({ status: "paused" });
      },
      finalize: async () => run(),
    };
    const scheduler = new InProcessScheduler(engine);
    await scheduler.kick("r1");
    await scheduler.drain();
    expect(steps).toBe(1);
  });

  it("reports errors instead of throwing out of the loop", async () => {
    const errors: unknown[] = [];
    const engine = {
      runStep: async () => {
        throw new Error("store down");
      },
      finalize: async () => run(),
    };
    const scheduler = new InProcessScheduler(engine, { onError: (_id, error) => errors.push(error) });
    await scheduler.kick("r1");
    await scheduler.drain();
    expect(errors).toHaveLength(1);
  });
});

describe("chunked finalize", () => {
  it("keeps sending queue messages until a chunked finalize completes", async () => {
    const sent: string[] = [];
    let finalized = 0;
    const engine = {
      runStep: async () => step({ status: "finalizing", needsFinalize: true }),
      finalize: async () => {
        finalized++;
        return run({ status: finalized === 1 ? "finalizing" : "completed" });
      },
    };
    const scheduler = new QueueScheduler(engine, {
      send: async (body) => {
        sent.push(body.runId);
      },
    });

    await scheduler.handle({ runId: "r1" });
    expect(sent).toEqual(["r1"]);
    await scheduler.handle({ runId: "r1" });
    expect(sent).toEqual(["r1"]);
    expect(finalized).toBe(2);
  });

  it("drains every chunk in the local in-process driver", async () => {
    let finalized = 0;
    const engine = {
      runStep: async () => step({ status: "finalizing", needsFinalize: true }),
      finalize: async () => {
        finalized++;
        return run({ status: finalized < 3 ? "finalizing" : "completed" });
      },
    };
    const scheduler = new InProcessScheduler(engine);
    await scheduler.kick("r1");
    await scheduler.drain();
    expect(finalized).toBe(3);
  });
});

describe("queue scheduler", () => {
  it("re-enqueues while running and finalizes off the queue message", async () => {
    const sent: string[] = [];
    let calls = 0;
    const engine = {
      runStep: async () => {
        calls++;
        return calls === 1 ? step({}) : step({ status: "finalizing", needsFinalize: true });
      },
      finalize: async () => run(),
    };
    const scheduler = new QueueScheduler(engine, {
      send: async (body) => {
        sent.push(body.runId);
      },
    });
    await scheduler.kick("r1");
    await scheduler.handle({ runId: "r1" });
    await scheduler.handle({ runId: "r1" });
    expect(sent).toEqual(["r1", "r1"]);
    expect(calls).toBe(2);
  });
});

describe("scheduler factory", () => {
  it("drives runs in process locally", () => {
    const engine = { runStep: async () => step({}), finalize: async () => run() };
    expect(createScheduler({ engine, runtime: "local" }).kind).toBe("in-process");
  });

  it("uses the queue on Workers when a binding exists", () => {
    const engine = { runStep: async () => step({}), finalize: async () => run() };
    expect(createScheduler({ engine, runtime: "worker", queue: { send: async () => {} } }).kind).toBe("queue");
  });

  it("falls back to client-driven when no queue is bound", () => {
    const engine = { runStep: async () => step({}), finalize: async () => run() };
    expect(createScheduler({ engine, runtime: "worker" })).toBeInstanceOf(ClientDrivenScheduler);
  });
});
