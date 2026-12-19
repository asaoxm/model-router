import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { describe, expect, it } from "vitest";
import { MemoryBenchStore } from "../bench/core/memory";
import type { BenchItem, BenchRun, BenchTask } from "../bench/core/schemas";
import { errorResponseBody } from "../core/errors";
import { defaultPolicy } from "../router/policy";
import type { RoutingDeps } from "./catalog-api";
import { createWinnerRulesApi, refreshWinnerRules } from "./winner-rules-api";

const tasks = Array.from({ length: 8 }, (_, index) => ({ id: `t${index}`, scorer: { kind: "exact" } }) as unknown as BenchTask);
const items = (key: string, pass: boolean) => tasks.map((task) => ({
  id: `${key}:${task.id}`, taskId: task.id, candidateKey: key, state: "done", score: pass ? 1 : 0, costPico: 0, judgeCostPico: 0,
}) as unknown as BenchItem);
const run = {
  id: "run_1", suiteId: "s", status: "completed",
  config: { candidates: [{ kind: "model", modelId: "a/strong" }, { kind: "model", modelId: "b/weak" }], sampleSeed: 0 },
} as unknown as BenchRun;

function mount() {
  const memory = new MemoryBenchStore();
  const store = Object.assign(memory, {
    getRun: async (id: string) => (id === run.id ? run : null),
    listRunItems: async () => [...items("model:a/strong", true), ...items("model:b/weak", false)],
    listTasks: async () => tasks,
  });
  const routing = { catalog: null, policy: defaultPolicy(), configuredProviders: new Set<string>() } as RoutingDeps;
  const app = new Hono();
  app.route("/", createWinnerRulesApi({ store, routing, clock: { now: () => 5 } }));
  app.onError((error, c) => {
    const { status, body } = errorResponseBody(error);
    return c.json(body, status as ContentfulStatusCode);
  });
  const send = (method: string, path: string, body?: unknown) => app.request(path, {
    method, headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { send, routing, store };
}

describe("winner rules API", () => {
  it("routes a task type to a clear winner on approval, and removes it again", async () => {
    const { send, routing } = mount();
    const check = await (await send("GET", "/admin/api/bench/runs/run_1/winner?candidate=model:b/weak")).json() as { eligible: boolean };
    expect(check.eligible).toBe(false);
    expect((await send("POST", "/admin/api/routing/winner-rules", { runId: "run_1", candidateKey: "model:b/weak", taskType: "code" })).status).toBe(400);

    const created = await send("POST", "/admin/api/routing/winner-rules", { runId: "run_1", candidateKey: "model:a/strong", taskType: "code" });
    expect(created.status).toBe(201);
    const body = await created.json() as { rule: { id: string; evidence: string }; summary: string };
    expect(body.summary).toBe("Requests the router classifies as coding now go to a/strong first.");
    expect(body.rule.evidence).toBe("Clearly better than b/weak on 8 tasks in benchmark run_1.");
    expect(routing.policy.rules[0]).toMatchObject({ when: { taskType: ["code"] }, use: { chain: ["a/strong"] } });

    expect((await send("DELETE", `/admin/api/routing/winner-rules/${body.rule.id}`)).status).toBe(200);
    expect(routing.policy.rules.some((rule) => rule.name.startsWith("benchmark-winner:"))).toBe(false);
    expect((await send("DELETE", `/admin/api/routing/winner-rules/${body.rule.id}`)).status).toBe(404);
  });

  it("keeps the loaded policy as the base across refreshes", async () => {
    const { routing, store } = mount();
    const loaded = routing.policy;
    await refreshWinnerRules(store, routing);
    await refreshWinnerRules(store, routing);
    expect(routing.basePolicy).toBe(loaded);
    expect(routing.policy.rules).toEqual(loaded.rules);
  });
});
