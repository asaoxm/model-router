import { describe, expect, it } from "vitest";
import { CatalogIndex } from "../catalog/index";
import { snapshotSchema, type CatalogEndpoint, type CatalogModel, type Provider } from "../catalog/schema";
import { fixedClock } from "../core/clock";
import { defaultPolicy } from "../router/policy";
import { MemoryEndpointStatsStore } from "../router/stats";
import { MemoryAdminStore } from "./admin-store";
import { createChatApi } from "./chat";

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

function model(): CatalogModel {
  return {
    id: "acme/one",
    name: "Acme One",
    author: "acme",
    modalities: { input: ["text"], output: ["text"] },
    contextLength: 128_000,
    sizeClass: "large",
    aliases: [],
  };
}

function endpoint(id: string, providerId: string): CatalogEndpoint {
  return {
    id,
    modelId: "acme/one",
    providerId,
    upstreamModelId: "upstream-one",
    pricing: { promptPico: 1_000, completionPico: 2_000 },
    contextLength: 128_000,
    supportedParameters: ["temperature"],
    status: "active",
    source: { name: "fixture", fetchedAt, confidence: "high" },
  };
}

const catalog = CatalogIndex.fromSnapshot(
  snapshotSchema.parse({
    version: "fixture-chat",
    generatedAt: 0,
    source: { name: "fixture", url: "https://models.dev/api.json", license: "MIT", attribution: "test" },
    counts: { providers: 2, models: 1, endpoints: 2 },
    providers: [provider("p1"), provider("p2")],
    models: [model()],
    endpoints: [endpoint("p1/one", "p1"), endpoint("p2/one", "p2")],
  }),
);

function api(
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response>,
  stats = new MemoryEndpointStatsStore(),
  admin = new MemoryAdminStore(fixedClock(1_000)),
) {
  const clock = fixedClock(1_000);
  return createChatApi({
    routing: {
      catalog,
      policy: defaultPolicy(),
      configuredProviders: new Set(["p1", "p2"]),
      stats,
    },
    clock,
    admin,
    keyFor: () => "test-key",
    fetchImpl,
  });
}

const request = {
  model: "acme/one",
  provider: { order: ["p1", "p2"] },
  messages: [{ role: "user", content: "hello" }],
};

describe("POST /api/v1/chat/completions", () => {
  it("executes the plan and reports the serving provider", async () => {
    const app = api(async () =>
      new Response(
        JSON.stringify({
          id: "up-1",
          choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 4, completion_tokens: 2 },
        }),
        { headers: { "content-type": "application/json" } },
      ),
    );

    const response = await app.request("/api/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.provider).toBe("p1");
    expect(body.model).toBe("acme/one");
    expect(response.headers.get("x-modelrouter-provider")).toBe("p1");
    expect(response.headers.get("x-generation-id")).toMatch(/^req_/);
  });

  it("rejects service-tier controls instead of silently ignoring them", async () => {
    const app = api(async () => {
      throw new Error("upstream should not be called");
    });

    for (const field of ["service_tier", "speed"]) {
      const response = await app.request("/api/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...request, [field]: "priority" }),
      });
      expect(response.status).toBe(400);
      expect(await response.text()).toContain(field);
    }

    const distillable = await app.request("/api/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...request,
        provider: { order: ["p1"], enforce_distillable_text: true },
      }),
    });
    expect(distillable.status).toBe(400);
    expect(await distillable.text()).toContain("distillable");
  });

  it("uses measured throughput for :nitro", async () => {
    const stats = new MemoryEndpointStatsStore();
    await stats.set({
      endpointId: "p1/one",
      ttfbMsEwma: 90,
      tokensPerSecEwma: 120,
      errorRateEwma: 0,
      sampleCount: 4,
      updatedAt: 900,
    });
    await stats.set({
      endpointId: "p2/one",
      ttfbMsEwma: 20,
      tokensPerSecEwma: 480,
      errorRateEwma: 0,
      sampleCount: 4,
      updatedAt: 900,
    });
    let called = "";
    const app = api(async (input) => {
      called = input;
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
        { headers: { "content-type": "application/json" } },
      );
    }, stats);

    const response = await app.request("/api/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...request, model: "acme/one:nitro", provider: undefined }),
    });
    expect(response.status).toBe(200);
    expect(called).toContain("p2.example");
  });

  it("streams SSE through the pass-through adapter", async () => {
    const app = api(async () => {
      const encoder = new TextEncoder();
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'));
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    });

    const response = await app.request("/api/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...request, stream: true }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(await response.text()).toContain("data: [DONE]");
  });

  it("returns a typed 502 when every upstream fails", async () => {
    const app = api(async () => new Response("down", { status: 503 }));
    const response = await app.request("/api/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    });
    expect(response.status).toBe(502);
    const body = (await response.json()) as { error?: { code?: string } };
    expect(body.error?.code).toBe("upstream_error");
  });

  it("logs routing features without prompt text, and logs a failed request for provider health", async () => {
    const admin = new MemoryAdminStore(fixedClock(1_000));
    const ok = api(async () => new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "hi" } }], usage: { prompt_tokens: 3, completion_tokens: 1 } }), { headers: { "content-type": "application/json" } }), undefined, admin);
    await ok.request("/api/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request) });
    const down = api(async () => new Response("down", { status: 503 }), undefined, admin);
    await down.request("/api/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request) });

    const { items } = await admin.listRequests({ cursor: null, limit: 10 });
    expect(items.map((item) => item.status).sort()).toEqual(["error", "ok"]);
    const failed = items.find((item) => item.status === "error")!;
    expect(failed.providerId).toBe("p2");
    expect(failed.attempts.length).toBe(2);
    expect(failed.features).toMatchObject({ taskType: expect.any(String), hasImages: false, hasTools: false });
    expect(JSON.stringify(items)).not.toContain("hello");
  });

  it("enforces an access key's rate limit, monthly cap and default route, and logs the key", async () => {
    const admin = new MemoryAdminStore(fixedClock(1_000));
    const { key } = await admin.createKey({ name: "app", rateLimitPerMin: 2, monthlyCapUsd: 1, defaultRoute: "acme/one" });
    const app = createChatApi({
      routing: { catalog, policy: defaultPolicy(), configuredProviders: new Set(["p1", "p2"]) },
      clock: fixedClock(1_000), admin, keyFor: () => "test-key",
      authorize: async () => key,
      fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "hi" } }], usage: { prompt_tokens: 3, completion_tokens: 1 } }), { headers: { "content-type": "application/json" } }),
    });
    const send = () => app.request("/api/v1/chat/completions", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...request, model: "auto" }),
    });
    const first = await send();
    expect(first.status).toBe(200);
    expect(first.headers.get("x-router-model")).toBe("acme/one");
    expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(429);

    const [logged] = (await admin.listRequests({ cursor: null, limit: 1 })).items;
    expect(logged!.keyId).toBe(key.id);
    expect(logged!.requestedModel).toBe("auto");
  });

  it("names the key's data rule when it leaves nothing to route to", async () => {
    const admin = new MemoryAdminStore(fixedClock(1_000));
    const { key } = await admin.createKey({ name: "local", privacy: "local" });
    const app = createChatApi({
      routing: { catalog, policy: defaultPolicy(), configuredProviders: new Set(["p1", "p2"]) },
      clock: fixedClock(1_000), admin, keyFor: () => "test-key", authorize: async () => key,
      fetchImpl: async () => new Response("{}"),
    });
    const response = await app.request("/api/v1/chat/completions", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...request, provider: undefined }),
    });
    expect(response.status).toBe(403);
    expect(JSON.stringify(await response.json())).toContain("local models only");
  });

  it("refuses a key that reached its monthly cap", async () => {
    const admin = new MemoryAdminStore(fixedClock(1_000));
    const { key } = await admin.createKey({ name: "capped", monthlyCapUsd: 0.000001 });
    await admin.recordRequest({
      id: "old", at: 500, requestedModel: "acme/one", servedModel: "acme/one", providerId: "p1", providerName: "p1", latencyMs: 1,
      promptTokens: 1, completionTokens: 1, costUsd: 0.000002, status: "ok", retried: false, attempts: [], trace: null,
      prompt: null, response: null, keyId: key.id,
    });
    const app = createChatApi({
      routing: { catalog, policy: defaultPolicy(), configuredProviders: new Set(["p1", "p2"]) },
      clock: fixedClock(1_000), admin, keyFor: () => "test-key", authorize: async () => key,
      fetchImpl: async () => new Response("{}"),
    });
    const response = await app.request("/api/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request) });
    expect(response.status).toBe(402);
    expect(JSON.stringify(await response.json())).toContain("monthly spending cap");
  });

  it("rejects a body without messages", async () => {
    const app = api(async () => new Response("{}"));
    const response = await app.request("/api/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "acme/one" }),
    });
    expect(response.status).toBe(400);
  });
});
