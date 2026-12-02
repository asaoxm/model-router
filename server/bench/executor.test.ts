import { describe, expect, it } from "vitest";
import { CatalogIndex } from "../catalog/index";
import { snapshotSchema, type CatalogEndpoint, type CatalogModel, type Provider } from "../catalog/schema";
import { fixedClock } from "../core/clock";
import { defaultPolicy } from "../router/policy";
import type { BenchMessage } from "./core/schemas";
import { createGatewayBenchExecutor } from "./executor";

const fetchedAt = "2026-11-12T00:00:00.000Z";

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
    upstreamModelId: `upstream-${providerId}`,
    pricing: { promptPico: 1_000, completionPico: 2_000 },
    contextLength: 128_000,
    supportedParameters: ["temperature", "max_tokens"],
    status: "active",
    source: { name: "fixture", fetchedAt, confidence: "high" },
  };
}

const catalog = CatalogIndex.fromSnapshot(
  snapshotSchema.parse({
    version: "fixture-bench-executor",
    generatedAt: 0,
    source: { name: "fixture", url: "https://models.dev/api.json", license: "MIT", attribution: "test" },
    counts: { providers: 2, models: 1, endpoints: 2 },
    providers: [provider("p1"), provider("p2")],
    models: [model()],
    endpoints: [endpoint("p1/one", "p1"), endpoint("p2/one", "p2")],
  }),
);

const messages: BenchMessage[] = [{ role: "user", content: "What is 2 + 2?" }];

function executor(fetchImpl: (input: string, init?: RequestInit) => Promise<Response>) {
  return createGatewayBenchExecutor({
    routing: {
      catalog,
      policy: defaultPolicy(),
      configuredProviders: new Set(["p1", "p2"]),
    },
    clock: fixedClock(1_000),
    keyFor: () => "test-key",
    fetchImpl,
  });
}

function okResponse(): Response {
  return new Response(
    JSON.stringify({
      id: "up-1",
      model: "acme/one",
      choices: [{ index: 0, message: { role: "assistant", content: "4" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 4, completion_tokens: 2 },
    }),
    { headers: { "content-type": "application/json" } },
  );
}

describe("benchmark executor", () => {
  it("reserves for every attempt and blocks a fallback before it reaches the provider", async () => {
    let calls = 0;
    let balance = 128_128_000;
    const run = executor(async () => {
      calls += 1;
      return new Response("Unknown outcome", { status: 503 });
    });
    const result = await run.execute({
      benchItemId: "budget", candidate: { kind: "model", modelId: "acme/one" }, messages,
      maxTokens: 64, temperature: 0, pinProvider: false, repeatIdx: 0,
      reserveSpend: async (maximum) => {
        if (maximum > balance) return null;
        balance -= maximum;
        return async (actual) => { balance += maximum - actual; };
      },
    });
    expect(result.error?.code).toBe("budget_exhausted");
    expect(calls).toBe(1);
    expect(balance).toBe(0);
  });

  it("executes a pinned model through the selected provider and exact cost", async () => {
    let called = "";
    let body: Record<string, unknown> = {};
    const run = executor(async (input, init) => {
      called = input;
      body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return okResponse();
    });

    const result = await run.execute({
      benchItemId: "run|task|model:acme/one|0",
      candidate: { kind: "model", modelId: "acme/one", providerId: "p2" },
      messages,
      maxTokens: 64,
      temperature: 0,
      pinProvider: true,
      providerId: "p2",
      repeatIdx: 0,
    });

    expect(result.error).toBeUndefined();
    expect(result.output).toBe("4");
    expect(result.finishReason).toBe("stop");
    expect(result.providerServed).toBe("p2");
    expect(result.endpointId).toBe("p2/one");
    expect(result.servedModel).toBe("acme/one");
    expect(result.tokensIn).toBe(4);
    expect(result.tokensOut).toBe(2);
    expect(result.costPico).toBe(4 * 1_000 + 2 * 2_000);
    expect(called).toContain("p2.example");
    // The adapter replaces the canonical id with the provider's upstream id.
    expect(body.model).toBe("upstream-p2");
    expect(body.temperature).toBe(0);
    expect(body.max_tokens).toBe(64);
  });

  it("refuses to pin a model without a provider", async () => {
    let called = false;
    const run = executor(async () => {
      called = true;
      return okResponse();
    });

    const result = await run.execute({
      benchItemId: "run|task|model:acme/one|0",
      candidate: { kind: "model", modelId: "acme/one" },
      messages,
      maxTokens: 64,
      temperature: 0,
      pinProvider: true,
      repeatIdx: 0,
    });

    expect(result.error?.code).toBe("invalid_request_error");
    expect(result.error?.message).toContain("provider");
    expect(result.error?.retryable).toBe(false);
    expect(called).toBe(false);
  });

  it("marks only retryable upstream failures for requeue", async () => {
    const retryable = await executor(async () => new Response("down", { status: 503 })).execute({
      benchItemId: "run|task|model:acme/one|0",
      candidate: { kind: "model", modelId: "acme/one", providerId: "p1" },
      messages,
      maxTokens: 64,
      temperature: 0,
      pinProvider: true,
      providerId: "p1",
      repeatIdx: 0,
    });
    expect(retryable.error?.code).toBe("upstream_error");
    expect(retryable.error?.retryable).toBe(true);

    const clientError = await executor(async () => new Response("bad request", { status: 400 })).execute({
      benchItemId: "run|task|model:acme/one|0",
      candidate: { kind: "model", modelId: "acme/one", providerId: "p1" },
      messages,
      maxTokens: 64,
      temperature: 0,
      pinProvider: true,
      providerId: "p1",
      repeatIdx: 0,
    });
    expect(clientError.error?.code).toBe("invalid_request_error");
    expect(clientError.error?.retryable).toBe(false);
  });

  it("runs router candidates through normal routing", async () => {
    let called = "";
    const run = executor(async (input) => {
      called = input;
      return okResponse();
    });

    const result = await run.execute({
      benchItemId: "run|task|router:router/cheapest|0",
      candidate: { kind: "router", routerId: "router/cheapest" },
      messages,
      maxTokens: 64,
      temperature: 0,
      pinProvider: false,
      repeatIdx: 0,
    });

    expect(result.error).toBeUndefined();
    expect(result.providerServed).toBeTruthy();
    expect(called).toContain(".example/v1/chat/completions");
  });
});
