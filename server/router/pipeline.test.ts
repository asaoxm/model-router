import { describe, expect, it } from "vitest";
import { CatalogIndex } from "../catalog/index";
import { snapshotSchema, type CatalogEndpoint, type CatalogModel, type CatalogSnapshot, type Provider } from "../catalog/schema";
import { parseModelRef } from "./model-ref";
import { defaultPolicy, loadPolicy } from "./policy";
import { planRoute, providerPreferencesSchema, type RouteContext } from "./pipeline";
import type { EndpointStat } from "./stats";
import { GatewayError } from "../core/errors";
import { fixedClock } from "../core/clock";

const fetchedAt = "2026-10-21T00:00:00.000Z";

function provider(id: string, kind: Provider["kind"] = "openai-compatible"): Provider {
  return {
    id,
    name: id,
    kind,
    baseUrl: `https://${id}.example/v1`,
    auth: { scheme: kind === "anthropic" ? "x-api-key" : "bearer", envVar: `${id.toUpperCase()}_API_KEY` },
    dataPolicy: { trainsOnData: true, retention: "unknown", zdr: false },
    quirks: {},
  };
}

function model(id: string, sizeClass: CatalogModel["sizeClass"], input: CatalogModel["modalities"]["input"], contextLength = 64_000): CatalogModel {
  return {
    id,
    name: id,
    author: id.split("/")[0]!,
    modalities: { input, output: ["text"] },
    contextLength,
    sizeClass,
    aliases: [],
  };
}

function endpoint(input: {
  id: string;
  modelId: string;
  providerId: string;
  prompt: number;
  completion: number;
  params: string[];
  contextLength?: number;
}): CatalogEndpoint {
  return {
    id: input.id,
    modelId: input.modelId,
    providerId: input.providerId,
    upstreamModelId: input.modelId,
    pricing: { promptPico: input.prompt, completionPico: input.completion },
    contextLength: input.contextLength ?? 64_000,
    supportedParameters: input.params,
    status: "active",
    source: { name: "fixture", fetchedAt, confidence: "high" },
  };
}

const providers = [provider("p1"), provider("p2"), provider("p3"), provider("p4"), provider("p5")];
const models: CatalogModel[] = [
  model("acme/small", "small", ["text"]),
  model("acme/large", "large", ["text"], 200_000),
  model("acme/vision", "large", ["text", "image"], 128_000),
  model("acme/mid", "medium", ["text"], 32_000),
  model("acme/small:free", "tiny", ["text"], 4_096),
];
const endpoints: CatalogEndpoint[] = [
  endpoint({ id: "p1/small", modelId: "acme/small", providerId: "p1", prompt: 100_000, completion: 300_000, params: ["temperature"] }),
  endpoint({ id: "p2/small", modelId: "acme/small", providerId: "p2", prompt: 200_000, completion: 600_000, params: ["temperature", "tools"] }),
  endpoint({ id: "p3/large", modelId: "acme/large", providerId: "p3", prompt: 3_000_000, completion: 15_000_000, params: ["tools", "response_format"], contextLength: 200_000 }),
  endpoint({ id: "p4/large", modelId: "acme/large", providerId: "p4", prompt: 2_500_000, completion: 10_000_000, params: ["tools"], contextLength: 200_000 }),
  endpoint({ id: "p2/vision", modelId: "acme/vision", providerId: "p2", prompt: 1_000_000, completion: 3_000_000, params: ["tools"], contextLength: 128_000 }),
  endpoint({ id: "p3/mid", modelId: "acme/mid", providerId: "p3", prompt: 400_000, completion: 1_200_000, params: ["temperature"], contextLength: 32_000 }),
  endpoint({ id: "p5/free", modelId: "acme/small:free", providerId: "p5", prompt: 0, completion: 0, params: ["temperature"], contextLength: 4_096 }),
];

const snapshot: CatalogSnapshot = snapshotSchema.parse({
  version: "fixture-1",
  generatedAt: 0,
  source: { name: "fixture", url: "https://models.dev/api.json", license: "MIT", attribution: "test" },
  counts: { providers: providers.length, models: models.length, endpoints: endpoints.length },
  providers,
  models,
  endpoints,
});

const catalog = CatalogIndex.fromSnapshot(snapshot);
const clock = fixedClock(1_000_000);

function context(overrides: Partial<RouteContext> = {}): RouteContext {
  return {
    catalog,
    policy: defaultPolicy(),
    configuredProviders: new Set(["p1", "p2", "p3", "p4", "p5"]),
    seed: 7,
    now: clock.now(),
    ...overrides,
  };
}

describe("model refs", () => {
  it.each([
    ["openai/gpt-5", "openai/gpt-5", null, null],
    ["acme/small:free", "acme/small", "free", null],
    ["acme/small:nitro", "acme/small", null, "throughput"],
    ["acme/small:floor", "acme/small", null, "price"],
    ["acme/small:free:nitro", "acme/small", "free", "throughput"],
    ["acme/small:nitro:floor", "acme/small", null, "price"],
    // `:exacto` is an active quality-first routing variant (compat matrix §2).
    ["acme/small:exacto", "acme/small", null, "quality"],
  ] as const)("parses %s", (raw, baseId, catalogVariant, sort) => {
    const parsed = parseModelRef(raw);
    expect(parsed.baseId).toBe(baseId);
    expect(parsed.catalogVariant).toBe(catalogVariant);
    expect(parsed.sort).toBe(sort);
  });

  it.each([
    ["acme/small:free:extended"],
    ["acme/small:online"],
    ["acme/small:nope"],
    [""],
  ])("rejects %s", (raw) => {
    expect(() => parseModelRef(raw)).toThrow(GatewayError);
  });
});

describe("planning", () => {
  it("is deterministic for a fixed seed", () => {
    const request = { model: "acme/small", messages: [{ role: "user", content: "hello there" }] };
    expect(planRoute(request, context())).toEqual(planRoute(request, context()));
  });

  it("orders by price when asked", () => {
    const plan = planRoute({ model: "acme/small", provider: { sort: "price" } }, context());
    expect(plan.attempts[0]!.endpointId).toBe("p1/small");
    expect(plan.trace.sort).toBe("price");
  });

  it("uses measured throughput for :nitro and ranks missing stats last", () => {
    const stats = new Map<string, EndpointStat>([
      ["p1/small", stat("p1/small", 60, 10)],
      ["p2/small", stat("p2/small", 20, 10)],
    ]);
    const plan = planRoute({ model: "acme/small:nitro" }, context({ stats }));
    expect(plan.attempts.map((a) => a.endpointId).slice(0, 2)).toEqual(["p1/small", "p2/small"]);

    const missing = planRoute(
      { model: "acme/small:nitro" },
      context({ stats: new Map([["p2/small", stat("p2/small", 20, 10)]]) }),
    );
    expect(missing.attempts[0]!.endpointId).toBe("p2/small");
    expect(missing.attempts.at(-1)!.endpointId).toBe("p1/small");
  });

  it("deprioritizes endpoints that miss soft performance hints", () => {
    const stats = new Map<string, EndpointStat>([
      ["p1/small", stat("p1/small", 5, 900)],
      ["p2/small", stat("p2/small", 100, 100)],
    ]);

    const price = planRoute({ model: "acme/small", provider: { sort: "price" } }, context({ stats }));
    expect(price.attempts[0]!.endpointId).toBe("p1/small");

    const throughput = planRoute(
      { model: "acme/small", provider: { sort: "price", preferred_min_throughput: 50 } },
      context({ stats }),
    );
    expect(throughput.attempts.map((attempt) => attempt.endpointId).slice(0, 2)).toEqual(["p2/small", "p1/small"]);

    const latency = planRoute(
      { model: "acme/small", provider: { sort: "price", preferred_max_latency: 0.5 } },
      context({ stats }),
    );
    expect(latency.attempts.map((attempt) => attempt.endpointId).slice(0, 2)).toEqual(["p2/small", "p1/small"]);
  });

  it("rejects unsupported performance-preference forms instead of ignoring them", () => {
    expect(providerPreferencesSchema.safeParse({ preferred_max_latency: 1 }).success).toBe(true);
    expect(providerPreferencesSchema.safeParse({ preferred_max_latency: { p50: 1 } }).success).toBe(false);
    expect(providerPreferencesSchema.safeParse({ enforce_distillable_text: true }).success).toBe(false);
  });

  it("honours provider only/ignore and explicit order", () => {
    expect(planRoute({ model: "acme/small", provider: { only: ["p2"] } }, context()).attempts.map((a) => a.providerId)).toEqual(["p2"]);
    expect(planRoute({ model: "acme/small", provider: { ignore: ["p1"] } }, context()).attempts.map((a) => a.providerId)).toEqual(["p2"]);
    const ordered = planRoute({ model: "acme/small", provider: { order: ["p2", "p1"] } }, context());
    expect(ordered.attempts.slice(0, 2).map((a) => a.providerId)).toEqual(["p2", "p1"]);
  });

  it("filters by capability, context, price and quantization", () => {
    const tools = planRoute({ model: "acme/small", hasTools: true }, context());
    expect(tools.attempts.map((a) => a.endpointId)).toEqual(["p2/small"]);

    const long = planRoute({ model: "acme/small", models: ["acme/large"], max_tokens: 100_000 }, context());
    expect(long.attempts.every((a) => a.modelId === "acme/large")).toBe(true);
    expect(long.trace.filtered.some((f) => f.reason === "context_too_small")).toBe(true);

    const cheap = planRoute({ model: "acme/small", provider: { max_price: { prompt: 0.15 } } }, context());
    expect(cheap.attempts.map((a) => a.endpointId)).toEqual(["p1/small"]);

    expect(() =>
      planRoute({ model: "acme/small", provider: { quantizations: ["int8"] } }, context()),
    ).toThrow(GatewayError);
  });

  it("never falls back when the caller disables it", () => {
    const plan = planRoute(
      { model: "acme/small", models: ["acme/large"], provider: { allow_fallbacks: false } },
      context(),
    );
    expect(plan.attempts.every((attempt) => attempt.modelId === "acme/small")).toBe(true);
    expect(plan.trace.notes.join(" ")).toContain("Fallbacks disabled");
  });

  it("skips endpoints whose circuit is open", () => {
    const plan = planRoute(
      { model: "acme/small" },
      context({ health: new Map([["p1/small", clock.now() + 10_000]]) }),
    );
    expect(plan.attempts.map((a) => a.endpointId)).toEqual(["p2/small"]);
    expect(plan.trace.filtered.some((f) => f.reason === "circuit_open")).toBe(true);
  });

  it("caps attempts at the policy limit", () => {
    const plan = planRoute({ model: "router/cheapest" }, context());
    expect(plan.attempts).toHaveLength(4);
  });
});

describe("virtual models and rules", () => {
  it("simulates the three baselines", () => {
    const large = planRoute({ model: "router/large", provider: { sort: "price" } }, context());
    expect(large.attempts.every((attempt) => attempt.modelId !== "acme/small")).toBe(true);
    expect(large.attempts[0]!.endpointId).toBe("p2/vision");

    const tiny = planRoute({ model: "router/tiny", provider: { sort: "price" } }, context());
    expect(tiny.attempts[0]!.modelId).toBe("acme/small:free");

    const cheapest = planRoute({ model: "router/cheapest" }, context());
    expect(cheapest.attempts[0]!.endpointId).toBe("p5/free");
    expect(cheapest.trace.virtual).toBe("router/cheapest");
  });

  it("applies the first matching rule", () => {
    const short = planRoute(
      { model: "router/rules", messages: [{ role: "user", content: "hi" }], provider: { sort: "price" } },
      context(),
    );
    expect(short.trace.rulesApplied).toEqual(["short-simple"]);
    expect(short.attempts[0]!.modelId).toBe("acme/small:free");

    const code = planRoute(
      {
        model: "router/rules",
        messages: [{ role: "user", content: "```ts\nfunction add(a, b) { return a + b; }\n```" }],
      },
      context(),
    );
    expect(code.trace.rulesApplied).toEqual(["code"]);
    expect(code.attempts.some((a) => a.modelId === "acme/large")).toBe(true);
  });

  it("requires vision for image prompts", () => {
    const plan = planRoute(
      {
        model: "router/rules",
        messages: [{ role: "user", content: "What is in this image?" }],
        hasImages: true,
      },
      context(),
    );
    expect(plan.trace.rulesApplied).toEqual(["vision"]);
    expect(plan.attempts.map((a) => a.endpointId)).toEqual(["p2/vision"]);
    expect(plan.trace.filtered.some((f) => f.reason === "no_vision")).toBe(true);
  });
});

describe("safety", () => {
  it("does not route to a provider without a key", () => {
    expect(() =>
      planRoute({ model: "acme/small", provider: { only: ["p2"] } }, context({ configuredProviders: new Set(["p1"]) })),
    ).toThrow(GatewayError);
  });

  it("reports unknown models and variants as 404", () => {
    const unknown = capture(() => planRoute({ model: "acme/nope" }, context()));
    expect(unknown).toBeInstanceOf(GatewayError);
    expect((unknown as GatewayError).status).toBe(404);

    const variant = capture(() => planRoute({ model: "acme/small:thinking" }, context()));
    expect((variant as GatewayError).status).toBe(404);
  });

  it("loads policy YAML and rejects broken policies", () => {
    const policy = loadPolicy(`
version: 1
defaults: { sort: price, maxAttempts: 2 }
tiers:
  tiny: { select: { sizeClass: [tiny] } }
virtual:
  router/custom: { chain: [tiny], sort: price }
rules:
  - name: images
    when: { hasImages: true }
    use: { chain: [tiny], require: { modalities: [image] } }
`);
    expect(policy.defaults.sort).toBe("price");
    const plan = planRoute({ model: "router/custom" }, context({ policy }));
    expect(plan.attempts[0]!.endpointId).toBe("p5/free");
    expect(() => loadPolicy("version: 2")).toThrow(/invalid/i);
  });
});

function stat(endpointId: string, throughput: number, ttfb: number): EndpointStat {
  return { endpointId, ttfbMsEwma: ttfb, tokensPerSecEwma: throughput, errorRateEwma: 0, sampleCount: 20, updatedAt: 0 };
}

function capture(fn: () => unknown): unknown {
  try {
    fn();
    return null;
  } catch (error) {
    return error;
  }
}
