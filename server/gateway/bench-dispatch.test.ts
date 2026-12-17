import { describe, expect, it } from "vitest";
import { createBenchApi } from "./bench-api";

/**
 * `/start` hands the run to the queue consumer when a producer binding exists,
 * and `/step` stays out of the way so two drivers cannot race the same items.
 */
function harness(driver: "queue" | "client", initialStatus: "ready" | "paused" = "ready") {
  let run: { id: string; status: string; spendPico: number; stoppedAtBudget: boolean } = {
    id: "run_1",
    status: initialStatus,
    spendPico: 0,
    stoppedAtBudget: false,
  };
  const sent: string[] = [];
  const steps: string[] = [];

  const api = createBenchApi({
    store: {
      getRun: async (id: string) => (id === run.id ? (run as never) : null),
      countItems: async () => ({ pending: 0, leased: 0, done: 0, failed: 0, skipped: 0 }),
    } as never,
    engine: {
      start: async () => {
        run = { ...run, status: "running" };
        return run as never;
      },
      resume: async () => {
        run = { ...run, status: "running" };
        return run as never;
      },
      runStep: async () => {
        steps.push(run.id);
        return {} as never;
      },
      finalize: async () => run as never,
    } as never,
    clock: { now: () => 0 },
    dispatch: {
      mode: async () => driver,
      enqueue: async (id: string) => {
        sent.push(id);
      },
    },
  });

  return { api, sent, steps };
}

const post = (path: string) =>
  new Request(`http://test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });

describe("benchmark queue dispatch", () => {
  it("sends the first message on start when a queue is bound", async () => {
    const { api, sent, steps } = harness("queue");

    const response = await api.request(post("/runs/run_1/start"));

    expect(response.status).toBe(200);
    expect(sent).toEqual(["run_1"]);
    expect(steps).toEqual([]);
  });

  it("does not drive a step itself while the queue owns the run", async () => {
    const { api, sent, steps } = harness("queue");
    await api.request(post("/runs/run_1/start"));

    const response = await api.request(post("/runs/run_1/step"));
    const body = (await response.json()) as { step: { executed: number; needsFinalize: boolean }; run: { status: string } };

    expect(response.status).toBe(200);
    expect(steps).toEqual([]);
    expect(body.step.executed).toBe(0);
    expect(body.step.needsFinalize).toBe(false);
    expect(body.run.status).toBe("running");
    expect(sent).toEqual(["run_1"]);
  });

  it("keeps client-driven stepping when no queue is bound", async () => {
    const { api, sent, steps } = harness("client");
    await api.request(post("/runs/run_1/start"));
    await api.request(post("/runs/run_1/step"));

    expect(sent).toEqual([]);
    expect(steps).toEqual(["run_1"]);
  });

  it("reports the driver so the console can poll instead of stepping", async () => {
    const queued = harness("queue");
    const queuedBody = (await (await queued.api.request(new Request("http://test/runs/run_1"))).json()) as {
      driver: string;
    };
    expect(queuedBody.driver).toBe("queue");

    const local = harness("client");
    const localBody = (await (await local.api.request(new Request("http://test/runs/run_1"))).json()) as {
      driver: string;
    };
    expect(localBody.driver).toBe("client");
  });

  it("dispatches again after a resume", async () => {
    const { api, sent } = harness("queue", "paused");

    const response = await api.request(post("/runs/run_1/resume"));

    expect(response.status).toBe(200);
    expect(sent).toEqual(["run_1"]);
  });
});
