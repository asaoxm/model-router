import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { describe, expect, it } from "vitest";
import { MemoryBenchStore } from "../bench/core/memory";
import { errorResponseBody } from "../core/errors";
import { defaultPolicy } from "../router/policy";
import type { RoutingDeps } from "./catalog-api";
import { createLabelsApi } from "./labels-api";

function setup(logPrompts = false) {
  const store = new MemoryBenchStore();
  const routing: RoutingDeps = { catalog: null, policy: defaultPolicy(), configuredProviders: new Set() };
  const app = new Hono();
  app.route("/", createLabelsApi({ store, routing, logPrompts, clock: { now: () => 1_000 } as never }));
  app.onError((error, c) => {
    const { status, body } = errorResponseBody(error);
    return c.json(body, status as ContentfulStatusCode);
  });
  const post = (body: unknown) => app.request("/admin/api/labels", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  return { app, store, routing, post };
}

const pick = {
  id: "turn-1",
  prompt: "Write a Python function that parses ISO 8601 dates.",
  candidates: [{ modelId: "ollama/qwen3.5-2b", providerId: "ollama" }, { modelId: "openai/gpt-5-mini", providerId: "openai" }],
  winnerModelId: "openai/gpt-5-mini",
};

describe("labels API", () => {
  it("stores a pick with a prompt hash and task, never the prompt by default", async () => {
    const { post, store, routing } = setup();
    const response = await post(pick);
    expect(response.status).toBe(201);
    const saved = (await store.listLabels())[0]!;
    expect(saved.prompt).toBeNull();
    expect(saved.promptHash).toMatch(/^[a-f0-9]{64}$/);
    expect(saved.task).toBeTruthy();
    expect(saved.candidates).toEqual([
      { modelId: "ollama/qwen3.5-2b", providerId: "ollama" },
      { modelId: "openai/gpt-5-mini", providerId: "openai" },
    ]);
    expect(routing.preferences?.get(saved.task)?.get("openai/gpt-5-mini")).toMatchObject({ wins: 1, comparisons: 1 });
  });

  it("keeps the prompt only when prompt logging is on", async () => {
    const { post, store } = setup(true);
    await post(pick);
    expect((await store.listLabels())[0]!.prompt).toBe(pick.prompt);
  });

  it("replaces a re-pick for the same turn and removes it on delete", async () => {
    const { app, post, store, routing } = setup();
    await post(pick);
    await post({ ...pick, winnerModelId: "ollama/qwen3.5-2b" });
    const labels = await store.listLabels();
    expect(labels).toHaveLength(1);
    expect(labels[0]!.winnerModelId).toBe("ollama/qwen3.5-2b");

    expect((await app.request("/admin/api/labels/turn-1", { method: "DELETE" })).status).toBe(200);
    expect(routing.preferences?.size).toBe(0);
    expect((await app.request("/admin/api/labels/turn-1", { method: "DELETE" })).status).toBe(404);
  });

  it("rejects a winner that was not compared", async () => {
    const { post } = setup();
    const response = await post({ ...pick, winnerModelId: "anthropic/claude-opus-5" });
    expect(response.status).toBe(400);
  });

  it("summarizes tallies with the ranking threshold", async () => {
    const { app, post } = setup();
    for (const id of ["1", "2", "3"]) await post({ ...pick, id });
    const summary = (await (await app.request("/admin/api/labels/summary")).json()) as {
      labels: number; minComparisons: number; rows: Array<{ modelId: string; wins: number; active: boolean }>;
    };
    expect(summary.labels).toBe(3);
    expect(summary.minComparisons).toBe(3);
    expect(summary.rows.find((row) => row.modelId === "openai/gpt-5-mini")).toMatchObject({ wins: 3, active: true });
  });
});
