import { describe, expect, it } from "vitest";
import { CatalogIndex } from "../catalog/index";
import { snapshotSchema, type CatalogEndpoint, type CatalogModel, type Provider } from "../catalog/schema";
import { fixedClock } from "../core/clock";
import { GatewayError } from "../core/errors";
import { picoPerTokenFromPerMTok } from "../core/money";
import { estimateTokens } from "./classify";
import { summarizeComparison } from "./explain";
import { contextRejection, dataPolicyRejection, diversifyChain, lifecycleRejection, staleFactNames } from "./gates";
import { planComparison, planRoute } from "./plan";
import { defaultPolicy } from "./policy";
import type { RouteContext, RouteRequest } from "./stages";
import { TOKEN_ESTIMATOR_VERSION, estimateTokensV2 } from "./tokens";

const NOW = Date.parse("2026-11-06T00:00:00.000Z");
const FRESH = "2026-11-01T00:00:00.000Z";
const OLD = "2026-06-01T00:00:00.000Z";

function provider(input: {
  id: string;
  kind?: Provider["kind"];
  zdr?: boolean;
  trainsOnData?: boolean | null;
  envVar?: string | null;
}): Provider {
  return {
    id: input.id,
    name: input.id,
    kind: input.kind ?? "openai-compatible",
    baseUrl: `https://${input.id}.example/v1`,
    auth: {
      scheme: input.kind === "local" ? "none" : "bearer",
      envVar: input.envVar === undefined ? `${input.id.toUpperCase()}_API_KEY` : input.envVar,
    },
    dataPolicy: { trainsOnData: input.trainsOnData ?? null, retention: "unknown", zdr: input.zdr ?? false },
    quirks: {},
  };
}

function model(input: {
  id: string;
  family: string;
  modalities?: CatalogModel["modalities"];
  contextLength?: number;
}): CatalogModel {
  return {
    id: input.id,
    name: input.id,
    author: input.id.split("/")[0]!,
    family: input.family,
    modalities: input.modalities ?? { input: ["text"], output: ["text"] },
    contextLength: input.contextLength ?? 64_000,
    sizeClass: "medium",
    aliases: [],
  };
}

function endpoint(input: {
  id: string;
  modelId: string;
  providerId: string;
  prompt: number;
  completion: number;
  params?: string[];
  contextLength?: number;
  fetchedAt?: string;
  local?: boolean;
}): CatalogEndpoint {
  return {
    id: input.id,
    modelId: input.modelId,
    providerId: input.providerId,
    upstreamModelId: input.modelId,
    pricing: { promptPico: input.prompt, completionPico: input.completion },
    contextLength: input.contextLength ?? 64_000,
    supportedParameters: input.params ?? ["temperature"],
    status: "active",
    ...(input.local !== undefined ? { local: input.local } : {}),
    source: { name: "fixture", fetchedAt: input.fetchedAt ?? FRESH, confidence: "high" },
  };
}

const providers = [
  provider({ id: "p1", trainsOnData: true, zdr: false }),
  provider({ id: "p2", trainsOnData: false, zdr: true }),
  provider({ id: "lm", kind: "local", envVar: null, trainsOnData: null }),
];

const models = [
  model({ id: "acme/big", family: "acme-big" }),
  model({ id: "acme/small", family: "acme-small" }),
  model({ id: "local/tiny", family: "local-tiny", contextLength: 32_000 }),
  model({ id: "acme/vision", family: "acme-vision", modalities: { input: ["text", "image"], output: ["text"] }, contextLength: 128_000 }),
  model({ id: "acme/stale", family: "acme-stale" }),
];

const endpoints = [
  endpoint({ id: "p1/big", modelId: "acme/big", providerId: "p1", prompt: 5_000_000, completion: 15_000_000, params: ["tools", "response_format"] }),
  endpoint({ id: "p1/small", modelId: "acme/small", providerId: "p1", prompt: 100_000, completion: 300_000 }),
  endpoint({ id: "p2/small", modelId: "acme/small", providerId: "p2", prompt: 200_000, completion: 600_000, params: ["temperature", "tools"] }),
  endpoint({ id: "lm/tiny", modelId: "local/tiny", providerId: "lm", prompt: 0, completion: 0, contextLength: 32_000, local: true }),
  endpoint({ id: "p1/vision", modelId: "acme/vision", providerId: "p1", prompt: 1_000_000, completion: 3_000_000, params: ["tools", "response_format"], contextLength: 128_000 }),
  endpoint({ id: "p1/stale", modelId: "acme/stale", providerId: "p1", prompt: 100_000, completion: 300_000, fetchedAt: OLD }),
];

const snapshot = snapshotSchema.parse({
  version: "fixture-gates",
  generatedAt: 0,
  source: { name: "fixture", url: "https://models.dev/api.json", license: "MIT", attribution: "test" },
  counts: { providers: providers.length, models: models.length, endpoints: endpoints.length },
  providers,
  models,
  endpoints,
});

const catalog = CatalogIndex.fromSnapshot(snapshot);

function context(overrides: Partial<RouteContext> = {}): RouteContext {
  return {
    catalog,
    policy: defaultPolicy(),
    configuredProviders: new Set(["p1", "p2"]),
    localProvidersDown: new Set(["lm"]),
    seed: 7,
    now: NOW,
    ...overrides,
  };
}

describe("token estimator v2", () => {
  it("keeps the v1 count for ASCII and charges CJK and emoji honestly", () => {
    expect(TOKEN_ESTIMATOR_VERSION).toBe("estimate-v2");
    expect(estimateTokens("")).toBe(0);
    // ASCII is unchanged from `chars / 4 * 1.1`.
    expect(estimateTokens("abcd")).toBe(2);
    expect(estimateTokens("abcdefgh")).toBe(3);
    // Three CJK characters are ~2 tokens, not 0.8.
    expect(estimateTokensV2("日本語")).toBe(3);
    expect(estimateTokensV2("😀😀")).toBe(3);
    expect(estimateTokensV2("abc日本")).toBe(3);
  });

  it("never estimates less than the ASCII rule for non-Latin text", () => {
    expect(estimateTokensV2("日本語")).toBeGreaterThan(estimateTokensV2("abc"));
    expect(estimateTokensV2("한국어 문장")).toBeGreaterThan(estimateTokensV2("abcde"));
  });
});

describe("hard gates", () => {
  it("excludes deprecated and retired models unless overridden", () => {
    expect(lifecycleRejection("active")).toBeNull();
    expect(lifecycleRejection(undefined)).toBeNull();
    expect(lifecycleRejection("deprecated")).toBe("lifecycle_deprecated");
    expect(lifecycleRejection("deprecated", { allowDeprecated: true })).toBeNull();
    expect(lifecycleRejection("retired", { allowDeprecated: true })).toBe("lifecycle_retired");
  });

  it("treats unknown data policy as unknown, not as a violation", () => {
    const unknown = provider({ id: "unknown", trainsOnData: null, zdr: false });
    expect(dataPolicyRejection({ zdr: false, denyCollection: false, provider: unknown, research: null })).toBeNull();
    expect(
      dataPolicyRejection({ zdr: false, denyCollection: true, provider: unknown, research: { trainsOnData: null } }),
    ).toBeNull();
  });

  it("rejects a provider that cannot meet zdr or data_collection: deny", () => {
    const p1 = catalog.getProvider("p1")!;
    const p2 = catalog.getProvider("p2")!;
    expect(dataPolicyRejection({ zdr: true, denyCollection: false, provider: p1, research: null })).toBe("zdr_required");
    expect(dataPolicyRejection({ zdr: true, denyCollection: false, provider: p2, research: null })).toBeNull();
    expect(dataPolicyRejection({ zdr: false, denyCollection: true, provider: p1, research: null })).toBe(
      "data_collection_denied",
    );
    expect(
      dataPolicyRejection({ zdr: true, denyCollection: false, provider: p2, research: { zeroRetention: false } }),
    ).toBe("zdr_required_research");
  });

  it("checks the context budget, not just the context window", () => {
    expect(contextRejection(8_000, 7_000, 1_000)).toBeNull();
    expect(contextRejection(8_000, 7_500, 1_000)).toBe("context_too_small");
    expect(contextRejection(0, 1_000_000, 1)).toBeNull();
  });

  it("flags facts older than 90 days without rejecting them", () => {
    expect(staleFactNames([{ name: "price", retrievedAt: FRESH }], NOW)).toEqual([]);
    expect(staleFactNames([{ name: "price", retrievedAt: OLD }], NOW)).toEqual(["price"]);
    expect(staleFactNames([{ name: "price", retrievedAt: OLD }], NOW, 365)).toEqual([]);
  });
});

describe("fallback diversity", () => {
  it("keeps the primary, prefers an alternate family second, and caps each provider", () => {
    const items: { modelId: string; endpoint: { id: string; providerId: string } }[] = [
      { modelId: "a/one", endpoint: { id: "e1", providerId: "p1" } },
      { modelId: "a/one", endpoint: { id: "e2", providerId: "p1" } },
      { modelId: "b/two", endpoint: { id: "e3", providerId: "p2" } },
      { modelId: "c/three", endpoint: { id: "e4", providerId: "p2" } },
      { modelId: "d/four", endpoint: { id: "e5", providerId: "p2" } },
    ];
    const out = diversifyChain(items, { familyOf: (id) => id.split("/")[0]! });

    expect(out[0]!.endpoint.id).toBe("e1");
    expect(out[1]!.modelId).toBe("b/two");
    expect(out.filter((item) => item.endpoint.providerId === "p2")).toHaveLength(2);
    expect(new Set(out.map((item) => item.endpoint.id)).size).toBe(out.length);
  });
});

describe("zero-key planning", () => {
  it("does not treat a catalog-local endpoint as available when nothing answered", () => {
    expect(() => planRoute({ model: "local/tiny" }, context())).toThrow(GatewayError);
  });

  it("routes to a local provider once discovery found it", () => {
    const plan = planRoute({ model: "local/tiny" }, context({ configuredProviders: new Set(["lm"]) }));
    expect(plan.attempts[0]!.providerId).toBe("lm");
  });

  it("reports best available, best overall and the missing credential", () => {
    const comparison = planComparison(
      { model: "acme/small", provider: { sort: "price" } },
      context({ configuredProviders: new Set() }),
    );

    expect(comparison.available.plan).toBeNull();
    expect(comparison.overall.plan?.attempts[0]?.endpointId).toBe("p1/small");
    expect(comparison.overall.needs).toEqual(["P1_API_KEY"]);
    expect(comparison.sameSelection).toBe(false);
    expect(comparison.availability.localDown).toEqual(["lm"]);
  });

  it("does not need a credential when the same endpoint is reachable", () => {
    const comparison = planComparison(
      { model: "acme/small", provider: { sort: "price" } },
      context(),
    );
    expect(comparison.sameSelection).toBe(true);
    expect(comparison.overall.needs).toEqual([]);
  });

  it("says 'best overall needs' in the human summary", () => {
    const summary = summarizeComparison(
      planComparison({ model: "acme/small", provider: { sort: "price" } }, context({ configuredProviders: new Set() })),
    );
    const text = summary.lines.join("\n");
    expect(text).toContain("Best available: none");
    expect(text).toContain("Best overall:");
    expect(text).toContain("P1_API_KEY");
  });
});

describe("gate composition", () => {
  it("is a stable golden trace for a fixed catalog and seed", () => {
    const plan = planRoute({ model: "acme/small", provider: { sort: "price" } }, context());
    expect(plan.attempts.map((attempt) => attempt.endpointId)).toEqual(["p1/small", "p2/small"]);
    expect(plan.trace.sort).toBe("price");
    expect(plan.trace.gateFlags).toEqual([]);
    expect(plan.trace.staleCandidates).toBe(0);
    expect(plan.trace.filteredCount).toBe(0);
  });

  it("flags stale facts and excludes them only under strictFreshness", () => {
    const flagged = planRoute({ model: "acme/stale" }, context());
    expect(flagged.trace.gateFlags).toEqual(["stale_fact"]);
    expect(flagged.trace.staleCandidates).toBe(1);

    expect(() => planRoute({ model: "acme/stale" }, context({ gates: { strictFreshness: true } }))).toThrow(GatewayError);
  });

  it("enforces data policy at the request level", () => {
    const denied = planRoute(
      { model: "acme/small", provider: { data_collection: "deny", sort: "price" } },
      context(),
    );
    expect(denied.attempts.map((attempt) => attempt.providerId)).toEqual(["p2"]);
    expect(denied.trace.filtered.some((entry) => entry.reason === "data_collection_denied")).toBe(true);

    const zdr = planRoute({ model: "acme/small", provider: { zdr: true, sort: "price" } }, context());
    expect(zdr.attempts.map((attempt) => attempt.providerId)).toEqual(["p2"]);
  });

  it("puts an alternate family ahead of a same-model second endpoint", () => {
    const policy = defaultPolicy();
    policy.virtual["router/multi"] = { chain: ["acme/small", "acme/big"] };
    const plan = planRoute({ model: "router/multi", provider: { sort: "price" } }, context({ policy }));

    // Price order inside the small group is p1 then p2; diversity must promote
    // the other family (big) ahead of the second small endpoint.
    expect(plan.attempts[0]!.modelId).toBe("acme/small");
    expect(plan.attempts[1]!.modelId).toBe("acme/big");
    expect(plan.attempts.filter((attempt) => attempt.modelId === "acme/big")).toHaveLength(1);
  });
});

describe("hard constraints are invariant", () => {
  it("never returns an attempt that violates a request constraint (500 seeded requests)", () => {
    let state = 12_345;
    const next = () => {
      state = (state * 1_664_525 + 1_013_904_223) >>> 0;
      return state / 4_294_967_296;
    };
    const modelIds = ["acme/big", "acme/small", "acme/vision", "local/tiny"];
    let planned = 0;

    for (let iteration = 0; iteration < 500; iteration++) {
      const modelId = modelIds[Math.floor(next() * modelIds.length)]!;
      const hasTools = next() < 0.3;
      const hasImages = next() < 0.2;
      const zdr = next() < 0.2;
      const deny = next() < 0.2;
      const maxPrice = next() < 0.2 ? next() * 10 : null;
      const maxTokens = Math.floor(next() * 200_000);

      const request: RouteRequest = {
        model: modelId,
        ...(hasTools ? { hasTools: true } : {}),
        ...(hasImages ? { hasImages: true } : {}),
        max_tokens: maxTokens,
        provider: {
          ...(zdr ? { zdr: true } : {}),
          ...(deny ? { data_collection: "deny" as const } : {}),
          ...(maxPrice !== null ? { max_price: { prompt: maxPrice } } : {}),
        },
      };

      let plan;
      try {
        plan = planRoute(request, context());
      } catch (error) {
        expect(error).toBeInstanceOf(GatewayError);
        continue;
      }
      planned++;

      for (const attempt of plan.attempts) {
        const endpoint = catalog.getEndpoint(attempt.endpointId)!;
        expect(endpoint.status).toBe("active");
        expect(["p1", "p2"]).toContain(endpoint.providerId);
        expect(zdr ? catalog.getProvider(endpoint.providerId)!.dataPolicy.zdr : true).toBe(true);
        expect(deny ? catalog.getProvider(endpoint.providerId)!.dataPolicy.trainsOnData !== true : true).toBe(true);
        if (hasTools) expect(endpoint.supportedParameters).toContain("tools");
        if (hasImages) expect(catalog.getModel(attempt.modelId)!.modalities.input).toContain("image");
        if (endpoint.contextLength > 0) {
          expect(plan.trace.features.promptTokensEst + maxTokens).toBeLessThanOrEqual(endpoint.contextLength);
        }
        if (maxPrice !== null) {
          expect(endpoint.pricing.promptPico).toBeLessThanOrEqual(picoPerTokenFromPerMTok(maxPrice));
        }
      }
    }

    // The generator must actually exercise successful plans, not only rejections.
    expect(planned).toBeGreaterThan(50);
  });
});
