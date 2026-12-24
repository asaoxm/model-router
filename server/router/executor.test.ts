import { describe, expect, it, vi } from "vitest";
import { CatalogIndex } from "../catalog/index";
import { snapshotSchema, type CatalogEndpoint, type CatalogModel, type Provider } from "../catalog/schema";
import { fixedClock } from "../core/clock";
import { defaultPolicy } from "./policy";
import { planRoute } from "./plan";
import { executePlan, type FetchLike } from "./executor";
import { MemoryEndpointStatsStore } from "./stats";

const fetchedAt = "2026-10-31T00:00:00.000Z";

function provider(id: string): Provider {
  return {
    id,
    name: id,
    kind: "openai-compatible",
    baseUrl: `https://${id}.example/v1`,
    auth: { scheme: "bearer", envVar: `${id.toUpperCase()}_API_KEY` },
    dataPolicy: { trainsOnData: false, retention: "none", zdr: true },
    quirks: {},
  };
}

function model(id: string): CatalogModel {
  return {
    id,
    name: id,
    author: "acme",
    modalities: { input: ["text"], output: ["text"] },
    contextLength: 128_000,
    sizeClass: "large",
    aliases: [],
  };
}

function endpoint(id: string, modelId: string, providerId: string): CatalogEndpoint {
  return {
    id,
    modelId,
    providerId,
    upstreamModelId: `${providerId}-${modelId}`,
    pricing: { promptPico: 1_000, completionPico: 2_000 },
    contextLength: 128_000,
    supportedParameters: ["temperature"],
    status: "active",
    source: { name: "fixture", fetchedAt, confidence: "high" },
  };
}

const catalog = CatalogIndex.fromSnapshot(
  snapshotSchema.parse({
    version: "fixture-executor",
    generatedAt: 0,
    source: { name: "fixture", url: "https://models.dev/api.json", license: "MIT", attribution: "test" },
    counts: { providers: 2, models: 1, endpoints: 2 },
    providers: [provider("p1"), provider("p2")],
    models: [model("acme/one")],
    endpoints: [endpoint("p1/one", "acme/one", "p1"), endpoint("p2/one", "acme/one", "p2")],
  }),
);

const plan = planRoute(
  { model: "acme/one", provider: { order: ["p1", "p2"] }, messages: [{ role: "user", content: "hello" }] },
  {
    catalog,
    policy: defaultPolicy(),
    configuredProviders: new Set(["p1", "p2"]),
    seed: 1,
    now: 1_000,
  },
);

const body = { model: "acme/one", messages: [{ role: "user", content: "hello" }] };

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

function sseResponse(chunks: string[], errorAfter?: boolean): Response {
  const encoder = new TextEncoder();
  let index = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(encoder.encode(chunks[index]!));
        index += 1;
        return;
      }
      if (errorAfter) controller.error(new Error("upstream broke"));
      else controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function deps(fetchImpl: FetchLike, stats = new MemoryEndpointStatsStore()) {
  return {
    fetch: fetchImpl,
    clock: fixedClock(1_000),
    catalog,
    keyFor: () => "test-key",
    stats,
  };
}

describe("executePlan", () => {
  it("retries a 500 and returns the translated completion with usage and a stat", async () => {
    const stats = new MemoryEndpointStatsStore();
    let calls = 0;
    const outcome = await executePlan(
      { plan, body, stream: false },
      deps(async () => {
        calls += 1;
        if (calls === 1) return new Response("boom", { status: 500 });
        return jsonResponse({
          id: "upstream-1",
          choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
        });
      }, stats),
    );

    expect(outcome.kind).toBe("json");
    if (outcome.kind !== "json") return;
    expect(calls).toBe(2);
    expect(outcome.attempts.map((attempt) => attempt.outcome)).toEqual(["error", "success"]);
    expect(outcome.body.model).toBe("acme/one");
    expect(outcome.usage).toEqual({ promptTokens: 7, completionTokens: 3 });
    const stat = await stats.get("p2/one");
    expect(stat?.sampleCount).toBe(1);
  });

  it("skips a provider after 401 and serves from the next provider", async () => {
    let calls = 0;
    const outcome = await executePlan(
      { plan, body, stream: false },
      deps(async () => {
        calls += 1;
        if (calls === 1) return new Response("no key", { status: 401 });
        return jsonResponse({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
      }),
    );

    expect(outcome.kind).toBe("json");
    if (outcome.kind !== "json") return;
    expect(outcome.served.providerId).toBe("p2");
    expect(outcome.attempts[0]).toMatchObject({ providerId: "p1", outcome: "error", status: 401 });
  });

  it("does not fail over after a keepalive-only stream, but does after real data", async () => {
    let calls = 0;
    const outcome = await executePlan(
      { plan, body, stream: true },
      deps(async () => {
        calls += 1;
        if (calls === 1) return sseResponse([": ping\n\n"]);
        return sseResponse(['data: {"choices":[{"delta":{"content":"hi"}}]}\n\n', "data: [DONE]\n\n"]);
      }),
    );

    expect(outcome.kind).toBe("stream");
    if (outcome.kind !== "stream") return;
    expect(calls).toBe(2);
    const text = await new Response(outcome.stream).text();
    expect(text).toContain('"content":"hi"');
    expect(text).toContain("data: [DONE]");
  });

  it("emits an in-stream error chunk when the upstream dies after the first payload", async () => {
    const outcome = await executePlan(
      { plan, body, stream: true },
      deps(async () => sseResponse(['data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'], true)),
    );

    expect(outcome.kind).toBe("stream");
    if (outcome.kind !== "stream") return;
    const text = await new Response(outcome.stream).text();
    expect(text).toContain('"finish_reason":"error"');
    expect(text).toContain("data: [DONE]");
  });

  it("returns a typed 502 when every attempt fails", async () => {
    await expect(
      executePlan(
        { plan, body, stream: false },
        deps(async () => new Response("down", { status: 503 })),
      ),
    ).rejects.toMatchObject({ code: "upstream_error", status: 502 });
  });

  it("lets the last unstreamed attempt finish a long answer, but keeps the limit while a fallback is left", async () => {
    vi.useFakeTimers();
    try {
      const slow = (ms: number, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
        const timer = setTimeout(() => resolve(jsonResponse({ choices: [{ index: 0, message: { role: "assistant", content: "late" }, finish_reason: "stop" }] })), ms);
        init?.signal?.addEventListener("abort", () => { clearTimeout(timer); reject(init.signal!.reason as Error); });
      });
      const run = async (ms: number, limit?: number) => {
        const result = executePlan({ plan, body, stream: false }, { ...deps((_url, init) => slow(ms, init)), ...(limit ? { attemptTimeoutMs: limit } : {}) })
          .then((outcome) => outcome.attempts.map((attempt) => attempt.outcome), (error: Error) => error.message);
        await vi.advanceTimersByTimeAsync(200_000);
        return result;
      };
      expect(await run(60_000)).toEqual(["timeout", "success"]);
      expect(typeof await run(120_000)).toBe("string");
      expect(typeof await run(60_000, 30_000)).toBe("string");
    } finally {
      vi.useRealTimers();
    }
  });
});
