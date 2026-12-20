import { taskSetFromPromptTest } from "../prompts/prompt-task-set";
import { describe, expect, it } from "vitest";
import { fixedClock } from "../core/clock";
import { loadConfig } from "../config/config";
import { BenchEngine, type BenchExecutor } from "../bench/engine/engine";
import { MemoryBenchStore } from "../bench/core/memory";
import { MemoryAdminStore } from "./admin-store";
import { createApp, type AppDeps } from "./app";
import { settingsSchema, statusSchema, accessKeySchema, policySchema } from "../../src/lib/api/schemas";
import type { RequestLog } from "../../src/lib/api/schemas";

const versions = { catalogVersion: "cat-1", gatewayVersion: "0.1.0", policyVersion: null };

const executor: BenchExecutor = {
  execute: async (request) => ({
    output: "42",
    finishReason: "stop",
    servedModel: request.candidate.kind === "model" ? request.candidate.modelId : "a/small",
    endpointId: "p1/a/b",
    providerServed: "p1",
    ttfbMs: 50,
    totalMs: 200,
    tokensIn: 20,
    tokensOut: 5,
    costPico: 100,
  }),
};

function harness(
  options: {
    env?: Record<string, string>;
    loaded?: boolean;
    worker?: boolean;
    brokenStorage?: boolean;
    inlineFinalize?: boolean;
  } = {},
) {
  const clock = fixedClock(1_700_000_000_000);
  const config = loadConfig({
    env: {
      ADMIN_TOKEN: "admin-token-123",
      ...(options.worker ? { MODELROUTER_RUNTIME: "worker" } : {}),
      ...options.env,
    },
  });
  const admin = new MemoryAdminStore(clock);
  if (options.brokenStorage) {
    admin.getSettings = async () => {
      throw new Error("disk is gone");
    };
  }
  const bench = new MemoryBenchStore();
  const engine = new BenchEngine({ store: bench, clock, executor, versions, stepItems: 20, delay: async () => {} });
  const deps: AppDeps = {
    config,
    admin,
    bench,
    engine,
    clock,
    versions,
    catalog: { version: "cat-1", size: 0, updatedAt: 0, loaded: options.loaded ?? true },
    ...(options.inlineFinalize !== undefined ? { inlineFinalize: options.inlineFinalize } : {}),
  };
  return { app: createApp(deps), admin, bench, engine, clock, deps };
}

const auth = { Authorization: "Bearer admin-token-123", "Content-Type": "application/json" };

describe("ops endpoints", () => {
  it("reports liveness and readiness separately", async () => {
    const { app } = harness();
    expect((await app.request("/health")).status).toBe(200);

    const notLoaded = harness({ loaded: false }).app;
    const ready = await notLoaded.request("/ready");
    expect(ready.status).toBe(503);
    expect(await ready.json()).toMatchObject({ ready: false, checks: { catalog: "missing" } });

    const broken = await harness({ brokenStorage: true }).app.request("/ready");
    expect(broken.status).toBe(503);
    expect(await broken.json()).toMatchObject({ checks: { storage: "down" } });
  });

  it("refuses to serve admin routes on Workers with no auth configured", async () => {
    const { app } = harness({ env: { ADMIN_TOKEN: "" }, worker: true });
    const response = await app.request("/admin/api/settings");
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).toContain("refuses to serve");
  });

  it("requires the admin token when one is configured", async () => {
    const { app } = harness();
    expect((await app.request("/admin/api/settings")).status).toBe(401);
    expect((await app.request("/admin/api/settings", { headers: { Authorization: "Bearer wrong-token" } })).status).toBe(401);

    const ok = await app.request("/admin/api/status", { headers: auth });
    expect(ok.status).toBe(200);
    const status = await ok.json();
    expect(() => statusSchema.parse(status)).not.toThrow();
    expect((await app.request("/admin/api/settings", { headers: auth })).status).toBe(200);
  });

  it("only accepts loopback hostnames in local mode without a token", async () => {
    const { app } = harness({ env: { ADMIN_TOKEN: "" } });
    expect((await app.request("/admin/api/settings", { headers: { host: "192.168.1.5:3000" } })).status).toBe(403);
    expect((await app.request("/admin/api/settings", { headers: { host: "localhost:3000" } })).status).toBe(200);
  });

  it("logs in and out through the session cookie", async () => {
    const { app } = harness();
    const session = await app.request("/admin/api/session");
    expect(await session.json()).toEqual({ authenticated: false, authRequired: true });

    const login = await app.request("/admin/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", host: "localhost" },
      body: JSON.stringify({ token: "admin-token-123" }),
    });
    expect(login.status).toBe(200);
    expect(login.headers.get("set-cookie")).toContain("mr_admin=");

    const bad = await app.request("/admin/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "nope" }),
    });
    expect(bad.status).toBe(401);
  });
});

describe("settings and keys", () => {
  it("saves settings and rejects values outside the schema", async () => {
    const { app } = harness();
    const saved = await app.request("/admin/api/settings", {
      method: "PUT",
      headers: auth,
      body: JSON.stringify({ retentionDays: 90, probeEnabled: true, probeDailyBudgetUsd: 2 }),
    });
    expect(saved.status).toBe(200);
    const body = settingsSchema.parse(await saved.json());
    expect(body.retentionDays).toBe(90);
    expect(body.probeEnabled).toBe(true);

    const invalid = await app.request("/admin/api/settings", {
      method: "PUT",
      headers: auth,
      body: JSON.stringify({ retentionDays: 5 }),
    });
    expect(invalid.status).toBe(400);
  });

  it("returns an access-key secret exactly once and never exposes the hash", async () => {
    const { app } = harness();
    const created = await app.request("/admin/api/keys", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ name: "CI", rateLimitPerMin: 60, monthlyCapUsd: 5 }),
    });
    expect(created.status).toBe(201);
    const payload = (await created.json()) as { key: unknown; secret: string };
    expect(payload.secret).toMatch(/^sk-mr-/);
    expect(payload.key).toMatchObject({ name: "CI", rateLimitPerMin: 60, monthlyCapUsd: 5 });
    expect(JSON.stringify(payload.key)).not.toContain("hash");

    const list = await app.request("/admin/api/keys", { headers: auth });
    const keys = await list.json();
    expect(Array.isArray(keys)).toBe(true);
    expect(JSON.stringify(keys)).not.toContain(payload.secret);
    expect(() => accessKeySchema.parse((keys as unknown[])[0])).not.toThrow();

    const keyId = (payload.key as { id: string }).id;
    expect((await app.request(`/admin/api/keys/${keyId}`, { method: "DELETE", headers: auth })).status).toBe(200);
    const after = (await (await app.request("/admin/api/keys", { headers: auth })).json()) as unknown[];
    expect(after).toHaveLength(0);
  });
});

describe("policy versions", () => {
  it("stores a validated version on save and restores an older one", async () => {
    const { app } = harness();
    const first = policySchema.parse({
      preset: "cheapest",
      fallbacks: [],
      rules: [],
      advancedYaml: null,
      updatedAt: 0,
    });
    const saved = await app.request("/admin/api/routing/policy", {
      method: "PUT",
      headers: auth,
      body: JSON.stringify(first),
    });
    expect(saved.status).toBe(200);

    const second = await app.request("/admin/api/routing/policy", {
      method: "PUT",
      headers: auth,
      body: JSON.stringify({ ...first, preset: "fastest" }),
    });
    expect(second.status).toBe(200);

    const versions = (await (await app.request("/admin/api/routing/versions", { headers: auth })).json()) as { id: string }[];
    expect(versions.length).toBe(2);
    expect(versions[0]!.id).not.toBe(versions[1]!.id);

    // Restore the older "cheapest" version.
    const restored = await app.request("/admin/api/routing/restore", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ id: versions[1]!.id }),
    });
    expect(restored.status).toBe(200);
    expect((await restored.json()) as { preset: string }).toMatchObject({ preset: "cheapest" });
  });

  it("rejects invalid advanced YAML", async () => {
    const { app } = harness();
    const body = {
      preset: "balanced",
      fallbacks: [],
      rules: [],
      advancedYaml: "a: [unclosed",
      updatedAt: 0,
    };
    const response = await app.request("/admin/api/routing/policy", {
      method: "PUT",
      headers: auth,
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain("YAML");
  });
});

describe("stats rollups", () => {
  it("aggregates pre-bucketed hourly rollups without scanning the log", async () => {
    const { app, admin, clock } = harness();
    const now = clock.now();
    await admin.recordRequest(requestLog("r1", now, 200, 1.5, "ok"));
    await admin.recordRequest(requestLog("r2", now + 60_000, 400, 0.5, "error"));

    const response = await app.request("/admin/api/stats?range=24h", { headers: auth });
    const stats = (await response.json()) as {
      requests: number;
      spendUsd: number;
      avgLatencyMs: number;
      errorRate: number;
      requestSeries: unknown[];
    };
    expect(stats.requests).toBe(2);
    expect(stats.spendUsd).toBeCloseTo(2, 10);
    expect(stats.avgLatencyMs).toBe(300);
    expect(stats.errorRate).toBe(0.5);
    expect(stats.requestSeries).toHaveLength(24);
  });
});

describe("OpenRouter generation lookup", () => {
  it("requires an id and 404s for an unknown one", async () => {
    const { app } = harness();
    expect((await app.request("/api/v1/generation", { headers: auth })).status).toBe(400);
    expect((await app.request("/api/v1/generation?id=nope", { headers: auth })).status).toBe(404);
  });

  it("accepts an access key or an admin credential, and nothing else", async () => {
    const { app, admin } = harness();
    const { secret, key } = await admin.createKey({ name: "ci" });
    expect((await app.request("/api/v1/generation?id=nope")).status).toBe(401);
    expect((await app.request("/api/v1/generation?id=nope", { headers: { Authorization: "Bearer sk-mr-not-a-key" } })).status).toBe(401);
    expect((await app.request("/api/v1/generation?id=nope", { headers: { Authorization: `Bearer ${secret}` } })).status).toBe(404);
    await admin.revokeKey(key.id);
    const revoked = await app.request("/api/v1/generation?id=nope", { headers: { Authorization: `Bearer ${secret}` } });
    expect(revoked.status).toBe(401);
    expect(JSON.stringify(await revoked.json())).toContain("invalid or revoked");
  });

  it("returns the recorded request in the documented shape", async () => {
    const { app, admin, clock } = harness();
    await admin.recordRequest(requestLog("req-1", clock.now(), 240, 0.25, "ok"));

    const response = await app.request("/api/v1/generation?id=req-1", { headers: auth });
    expect(response.status).toBe(200);
    const { data } = (await response.json()) as {
      data: { id: string; model: string; provider_name: string; tokens_prompt: number; total_cost: number; finish_reason: string };
    };
    expect(data).toMatchObject({
      id: "req-1",
      model: "a/b",
      provider_name: "Provider",
      tokens_prompt: 10,
      total_cost: 0.25,
      finish_reason: "stop",
    });
  });
});

describe("bench Admin API", () => {
  async function suite(app: ReturnType<typeof harness>["app"], tasks = 2) {
    const response = await app.request("/admin/api/bench/suites", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        name: "Math check",
        tasks: Array.from({ length: tasks }, (_, index) => ({
          prompt: `what is 40 + ${index + 2}`,
          expected: 42,
          scorer: { kind: "numeric" },
          category: "math",
        })),
      }),
    });
    expect(response.status).toBe(201);
    return (await response.json()) as { id: string; taskCount: number };
  }

  it("defers finalization when the driver asks, and caches it on /finalize", async () => {
    const { app } = harness({ inlineFinalize: false });
    const created = await suite(app);
    const run = (await (
      await app.request("/admin/api/bench/runs", {
        method: "POST",
        headers: auth,
        body: JSON.stringify({
          suiteId: created.id,
          candidates: [{ kind: "model", modelId: "a/b", providerId: "p1" }],
          budgetUsd: 1,
        }),
      })
    ).json()) as { id: string };

    await app.request(`/admin/api/bench/runs/${run.id}/start`, { method: "POST", headers: auth });
    const running = await app.request(`/admin/api/bench/runs/${run.id}/finalize`, { method: "POST", headers: auth });
    expect(running.status).toBe(400);

    let step: { needsFinalize: boolean; done: boolean } = { needsFinalize: false, done: false };
    for (let i = 0; i < 4 && !step.needsFinalize; i++) {
      const body = (await (
        await app.request(`/admin/api/bench/runs/${run.id}/step`, { method: "POST", headers: auth })
      ).json()) as { step: typeof step };
      step = body.step;
    }
    expect(step).toMatchObject({ needsFinalize: true, done: false });

    const pending = (await (await app.request(`/admin/api/bench/runs/${run.id}`, { headers: auth })).json()) as {
      run: { status: string; summary: unknown };
    };
    expect(pending.run.status).toBe("finalizing");
    expect(pending.run.summary).toBeNull();

    const finalized = await app.request(`/admin/api/bench/runs/${run.id}/finalize`, { method: "POST", headers: auth });
    expect(finalized.status).toBe(200);
    const done = (await finalized.json()) as { status: string; summary: { candidates: { score: number }[] } };
    expect(done.status).toBe("completed");
    expect(done.summary.candidates[0]!.score).toBe(1);

    // Retrying a finalize is safe and returns the cached summary.
    const again = await app.request(`/admin/api/bench/runs/${run.id}/finalize`, { method: "POST", headers: auth });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(done);
  });

  it("creates a suite and a run, then steps it to completion", async () => {
    const { app, bench } = harness();
    const created = await suite(app);
    expect(created.taskCount).toBe(2);

    const dry = await app.request("/admin/api/bench/runs", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        suiteId: created.id,
        candidates: [{ kind: "model", modelId: "a/b", providerId: "p1" }],
        budgetUsd: 1,
        dryRun: true,
      }),
    });
    expect(dry.status).toBe(200);
    expect((await dry.json()) as { estimate: { tasks: number } }).toMatchObject({ estimate: { tasks: 2 } });

    const runResponse = await app.request("/admin/api/bench/runs", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        suiteId: created.id,
        candidates: [{ kind: "model", modelId: "a/b", providerId: "p1" }],
        budgetUsd: 1,
      }),
    });
    expect(runResponse.status).toBe(201);
    const run = (await runResponse.json()) as { id: string; status: string };
    expect(run.status).toBe("ready");

    expect((await app.request(`/admin/api/bench/runs/${run.id}/start`, { method: "POST", headers: auth })).status).toBe(200);
    for (let i = 0; i < 4; i++) {
      const step = (await (
        await app.request(`/admin/api/bench/runs/${run.id}/step`, { method: "POST", headers: auth })
      ).json()) as { step: { done: boolean } };
      if (step.step.done) break;
    }

    const detail = (await (await app.request(`/admin/api/bench/runs/${run.id}`, { headers: auth })).json()) as {
      run: { status: string; spendPico: number; manifest: unknown; summary: { candidates: { score: number }[] } };
      counts: { done: number };
      progressPct: number;
    };
    expect(detail.run.status).toBe("completed");
    expect(detail.counts.done).toBe(2);
    expect(detail.run.spendPico).toBe(200);
    expect(detail.run.summary.candidates[0]!.score).toBe(1);
    expect(detail.run.manifest).toBeTruthy();
    expect(detail.progressPct).toBe(100);

    const items = (await (
      await app.request(`/admin/api/bench/runs/${run.id}/items?filter=all`, { headers: auth })
    ).json()) as { items: unknown[] };
    expect(items.items).toHaveLength(2);

    const exported = await app.request(`/admin/api/bench/runs/${run.id}/export?format=json`, { headers: auth });
    expect(exported.status).toBe(200);
    const exportBody = (await exported.json()) as { manifest: unknown; items: unknown[] };
    expect(exportBody.manifest).toBeTruthy();
    expect(exportBody.items).toHaveLength(2);

    const csv = await app.request(`/admin/api/bench/runs/${run.id}/export?format=csv`, { headers: auth });
    expect(csv.headers.get("content-type")).toContain("text/csv");

    expect(await bench.countItems(run.id)).toMatchObject({ done: 2 });
  });

  it("requires a budget and refuses a judge that is also a candidate", async () => {
    const { app } = harness();
    const created = await suite(app, 1);
    const noBudget = await app.request("/admin/api/bench/runs", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ suiteId: created.id, candidates: [{ kind: "model", modelId: "a/b" }] }),
    });
    expect(noBudget.status).toBe(400);

    const selfJudge = await app.request("/admin/api/bench/runs", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        suiteId: created.id,
        candidates: [{ kind: "model", modelId: "a/b" }],
        budgetUsd: 1,
        judge: { model: "a/b", rubricId: "correctness" },
      }),
    });
    expect(selfJudge.status).toBe(400);
    expect(JSON.stringify(await selfJudge.json())).toContain("grader");

    const pinnedWithoutProvider = await app.request("/admin/api/bench/runs", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        suiteId: created.id,
        candidates: [{ kind: "model", modelId: "a/b" }],
        budgetUsd: 1,
      }),
    });
    expect(pinnedWithoutProvider.status).toBe(400);
    expect(JSON.stringify(await pinnedWithoutProvider.json())).toContain("provider");

    const unpinned = await app.request("/admin/api/bench/runs", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        suiteId: created.id,
        candidates: [{ kind: "model", modelId: "a/b" }],
        budgetUsd: 1,
        pinProvider: false,
      }),
    });
    expect(unpinned.status).toBe(201);
  });

  it("stores a task set built from a prompt test, with each example's check", async () => {
    const { app } = harness();
    const body = taskSetFromPromptTest({
      variants: ["Capital of {{input}}?", "Reply with only the capital of {{input}}."],
      examples: [{ input: "France", expected: "Paris" }, { input: "Peru", expected: "^Lima\\.?$" }],
      check: "regex",
    }, 1);
    const created = await app.request("/admin/api/bench/suites", { method: "POST", headers: auth, body: JSON.stringify(body) });
    expect(created.status).toBe(201);
    const { id, taskCount, source } = (await created.json()) as { id: string; taskCount: number; source: string };
    expect({ taskCount, source }).toEqual({ taskCount: 2, source: "manual" });
    const detail = (await (await app.request(`/admin/api/bench/suites/${id}`, { headers: auth })).json()) as {
      tasks: Array<{ messages: Array<{ content: string }>; scorer: unknown; expected: unknown }>;
    };
    expect(detail.tasks.map((task) => [task.messages[0]!.content, task.scorer, task.expected])).toEqual([
      ["Reply with only the capital of France.", { kind: "regex", pattern: "Paris" }, "Paris"],
      ["Reply with only the capital of Peru.", { kind: "regex", pattern: "^Lima\\.?$" }, "^Lima\\.?$"],
    ]);
  });

  it("rejects an oversized suite upload before parsing it", async () => {
    const { app } = harness();
    const response = await app.request("/admin/api/bench/suites", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ name: "Too big", text: "x".repeat(5 * 1024 * 1024 + 70 * 1024), format: "jsonl" }),
    });
    expect(response.status).toBe(413);
  });

  it("compares two candidates on paired tasks without overclaiming", async () => {
    const { app } = harness();
    const response = await app.request("/admin/api/bench/suites", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        name: "Pair",
        tasks: [
          { prompt: "one", expected: 42, scorer: { kind: "numeric" } },
          { prompt: "two", expected: 42, scorer: { kind: "numeric" } },
        ],
      }),
    });
    const created = (await response.json()) as { id: string };
    const run = (await (
      await app.request("/admin/api/bench/runs", {
        method: "POST",
        headers: auth,
        body: JSON.stringify({
          suiteId: created.id,
          candidates: [
            { kind: "model", modelId: "a/b", providerId: "p1" },
            { kind: "model", modelId: "a/c", providerId: "p1" },
          ],
          budgetUsd: 1,
        }),
      })
    ).json()) as { id: string };

    await app.request(`/admin/api/bench/runs/${run.id}/start`, { method: "POST", headers: auth });
    for (let i = 0; i < 3; i++) await app.request(`/admin/api/bench/runs/${run.id}/step`, { method: "POST", headers: auth });

    const compare = await app.request(`/admin/api/bench/runs/${run.id}/compare`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ a: "model:a/b", b: "model:a/c" }),
    });
    expect(compare.status).toBe(200);
    const result = (await compare.json()) as { tasks: number; clear: boolean; sentence: string; discordant: unknown };
    expect(result.tasks).toBe(2);
    expect(result.clear).toBe(false);
    expect(result.sentence).toContain("No clear difference");
  });
});

function requestLog(id: string, at: number, latencyMs: number, costUsd: number, status: "ok" | "error"): RequestLog {
  return {
    id,
    at,
    requestedModel: "a/b",
    servedModel: "a/b",
    providerId: "p1",
    providerName: "Provider",
    latencyMs,
    promptTokens: 10,
    completionTokens: 5,
    costUsd,
    status,
    retried: false,
    attempts: [],
    trace: null,
    prompt: null,
    response: null,
  };
}
