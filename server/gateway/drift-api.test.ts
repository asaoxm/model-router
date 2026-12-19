import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { describe, expect, it } from "vitest";
import { MemoryBenchStore } from "../bench/core/memory";
import type { BenchItem, BenchRun, BenchTask } from "../bench/core/schemas";
import type { DriftRunner } from "../bench/drift-runner";
import { errorResponseBody } from "../core/errors";
import type { DriftState } from "../../src/lib/api/schemas";
import { createDriftApi, type DriftApiDeps } from "./drift-api";

const tasks = Array.from({ length: 10 }, (_, index) => ({ id: `t${index}`, scorer: { kind: "exact" } }) as unknown as BenchTask);
const items = (pass: boolean) => tasks.map((task) =>
  ({ taskId: task.id, candidateKey: "model:ollama/qwen", state: "done", score: pass ? 1 : 0, costPico: 0, judgeCostPico: 0 }) as unknown as BenchItem);
const run = (id: string, modelId = "ollama/qwen"): BenchRun =>
  ({ id, suiteId: "s", status: "completed", config: { candidates: [{ kind: "model", modelId }] } }) as unknown as BenchRun;
const runs = new Map([["src", run("src")], ["next", run("next")], ["paid", run("paid", "openai/gpt")]]);
const pinnedPaid = {
  ...run("pinned-paid", "openai/gpt-oss-20b"),
  config: { pinProvider: true, candidates: [{ kind: "model", modelId: "openai/gpt-oss-20b", providerId: "groq" }] },
} as unknown as BenchRun;
runs.set("pinned-paid", pinnedPaid);

function mount(overrides: Partial<DriftApiDeps> = {}) {
  const store = Object.assign(new MemoryBenchStore(), {
    getRun: async (id: string) => runs.get(id) ?? null,
    listRunItems: async (id: string) => items(id === "src"),
    listTasks: async () => tasks,
  });
  const runner: DriftRunner = { tick: async () => ({ started: [], held: [] }), idle: async () => {} };
  const app = new Hono();
  app.route("/", createDriftApi({
    store,
    clock: { now: () => 1_000 },
    probes: { enabled: true, dailyBudgetUsd: 0.1, includePaid: false },
    runner,
    // gpt-oss-20b is free at some provider but not at Groq.
    pricing: (modelId, providerId) =>
      modelId.startsWith("ollama/") || (modelId === "openai/gpt-oss-20b" && providerId !== "groq")
        ? { promptPico: 0, completionPico: 0 }
        : { promptPico: 5, completionPico: 5 },
    ...overrides,
  }));
  app.onError((error, c) => {
    const { status, body } = errorResponseBody(error);
    return c.json(body, status as ContentfulStatusCode);
  });
  const send = (method: string, path: string, body?: unknown) => app.request(path, {
    method, headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { send, store };
}

describe("drift API", () => {
  it("is local-only: on Workers it reports that and refuses to schedule", async () => {
    const { send } = mount({ runner: undefined });
    const state = await (await send("GET", "/admin/api/bench/drift")).json() as DriftState;
    expect(state).toMatchObject({ available: false, enabled: false, schedules: [] });
    expect(state.note).toMatch(/local gateway/);
    expect((await send("POST", "/admin/api/bench/drift", { sourceRunId: "src", everyHours: 24, budgetUsd: 0.01 })).status).toBe(503);
  });

  it("needs probes on, a limit inside the daily budget and free models", async () => {
    expect((await mount({ probes: { enabled: false, dailyBudgetUsd: 1, includePaid: false } }).send("POST", "/admin/api/bench/drift", { sourceRunId: "src", everyHours: 24, budgetUsd: 0.01 })).status).toBe(503);
    const { send } = mount();
    expect((await send("POST", "/admin/api/bench/drift", { sourceRunId: "src", everyHours: 24, budgetUsd: 0.5 })).status).toBe(400);
    const paid = await send("POST", "/admin/api/bench/drift", { sourceRunId: "paid", everyHours: 24, budgetUsd: 0.01 });
    expect(paid.status).toBe(400);
    expect(JSON.stringify(await paid.json())).toContain("openai/gpt may cost money");
    // Pinned to a paid provider: not free just because another provider is.
    expect((await send("POST", "/admin/api/bench/drift", { sourceRunId: "pinned-paid", everyHours: 24, budgetUsd: 0.01 })).status).toBe(400);
    expect((await mount({ probes: { enabled: true, dailyBudgetUsd: 1, includePaid: true } }).send("POST", "/admin/api/bench/drift", { sourceRunId: "paid", everyHours: 24, budgetUsd: 0.01 })).status).toBe(201);
  });

  it("lists schedules with the newest re-run compared to the run before, and deletes them", async () => {
    const { send, store } = mount();
    const created = await (await send("POST", "/admin/api/bench/drift", { sourceRunId: "src", everyHours: 24, budgetUsd: 0.02 })).json() as { id: string; nextAt: number };
    expect(created.nextAt).toBe(1_000 + 24 * 60 * 60 * 1000);
    await store.saveDriftRun({ scheduleId: created.id, runId: "next", startedAt: 900, budgetPico: 20_000_000_000 });
    const state = await (await send("GET", "/admin/api/bench/drift")).json() as DriftState;
    expect(state).toMatchObject({ available: true, enabled: true, reservedTodayUsd: 0.02 });
    expect(state.schedules[0]).toMatchObject({ runIds: ["next"], budgetUsd: 0.02 });
    expect(state.schedules[0]?.latest?.summary).toBe("Clearly worse than the run before: ollama/qwen.");
    expect((await send("DELETE", `/admin/api/bench/drift/${created.id}`)).status).toBe(200);
    expect((await send("DELETE", `/admin/api/bench/drift/${created.id}`)).status).toBe(404);
  });
});
