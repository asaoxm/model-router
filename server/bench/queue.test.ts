import { describe, expect, it } from "vitest";
import type { StepResult } from "./engine/engine";
import { consumeBenchQueueBatch, parseBenchQueueMessage } from "./queue";

function step(overrides: Partial<StepResult> = {}): StepResult {
  return {
    executed: 1,
    status: "running",
    done: false,
    needsFinalize: false,
    spendPico: 0,
    stoppedAtBudget: false,
    ...overrides,
  };
}

function fakeQueue() {
  const sent: Array<{ runId: string }> = [];
  return {
    sent,
    send: async (body: { runId: string }) => {
      sent.push(body);
    },
  };
}

describe("bench queue consumer", () => {
  it("re-enqueues while the run is running and finalizes once it settles", async () => {
    const queue = fakeQueue();
    // One message drives exactly one step: the first re-sends, the second settles.
    const results = [step(), step({ status: "finalizing", needsFinalize: true })];
    const finalized: string[] = [];
    const engine = {
      runStep: async () => results.shift() ?? step({ status: "completed" }),
      finalize: async (runId: string) => {
        finalized.push(runId);
        return { id: runId } as never;
      },
    };

    const stats = await consumeBenchQueueBatch({
      engine,
      queue,
      messages: [{ body: { runId: "run_1" } }, { body: { runId: "run_1" } }],
    });

    expect(stats).toEqual({ handled: 2, skipped: 0, failed: 0 });
    expect(queue.sent).toEqual([{ runId: "run_1" }]);
    expect(finalized).toEqual(["run_1"]);
  });

  it("skips malformed bodies instead of retrying them forever", async () => {
    const queue = fakeQueue();
    const engine = {
      runStep: async () => step({ status: "completed" }),
      finalize: async () => ({}) as never,
    };

    const stats = await consumeBenchQueueBatch({
      engine,
      queue,
      messages: [
        { body: null },
        { body: { runId: "" } },
        { body: { runId: 42 } },
        { body: { runId: "run_ok" } },
      ],
    });

    expect(stats).toEqual({ handled: 1, skipped: 3, failed: 0 });
  });

  it("counts failed steps so the caller can retry the batch", async () => {
    const queue = fakeQueue();
    const errors: string[] = [];
    const engine = {
      runStep: async () => {
        throw new Error("provider exploded");
      },
      finalize: async () => ({}) as never,
    };

    const stats = await consumeBenchQueueBatch({
      engine,
      queue,
      messages: [{ body: { runId: "run_1" } }, { body: { runId: "run_2" } }],
      onError: (runId) => errors.push(runId),
    });

    expect(stats).toEqual({ handled: 2, skipped: 0, failed: 2 });
    expect(errors).toEqual(["run_1", "run_2"]);
  });
});

describe("parseBenchQueueMessage", () => {
  it("accepts only a non-empty string runId", () => {
    expect(parseBenchQueueMessage({ runId: "run_1" })).toEqual({ runId: "run_1" });
    expect(parseBenchQueueMessage({ runId: "x".repeat(129) })).toBeNull();
    expect(parseBenchQueueMessage("run_1")).toBeNull();
    expect(parseBenchQueueMessage(undefined)).toBeNull();
  });
});
