import { Hono } from "hono";
import { z } from "zod";
import { parseGeminiMedia } from "../adapters/gemini-media";
import { GatewayError } from "../core/errors";
import type { Clock } from "../core/clock";
import { hashString } from "../core/rng";
import type { CatalogIndex } from "../catalog/index";
import { modalitySchema, type CatalogEndpoint, type CatalogModel } from "../catalog/schema";
import type { PreferenceIndex } from "../labels/labels";
import type { PolicyConfig } from "../router/policy";
import type { ProfileIndex } from "../research/index";
import type { RouterRanker } from "../router/learned/ranker";
import type { ValueRouter } from "../router/value/rank";
import type { EndpointStatsStore } from "../router/stats";
import { dataPolicyRejection, lifecycleRejection } from "../router/gates";
import { planRoute, providerPreferencesSchema } from "../router/pipeline";
import type { RouteAttempt, RoutingPlan } from "../router/pipeline";
import { parseModelRef } from "../router/model-ref";
import { ACCESS, choosePicks, PICK_UTILITY } from "../router/picks";
import type { UtilityPreset } from "../router/utility";
import { classify } from "../router/classify";
import { guessWork } from "../router/work";
import { isAgentTools } from "../router/agent-work";
import { assessRequest, inspectMessageContent } from "../router/assess";
import { parseRequest, type RouteContext, type RouteRequest } from "../router/stages";
import type { CatalogExport, Endpoint, Model, Provider, RoutingTrace, TraceCandidate } from "../../src/lib/api/schemas";
import { providerHealth, type RequestLogStore } from "./request-log";

export interface RoutingDeps {
  catalog: CatalogIndex | null;
  policy: PolicyConfig;
  configuredProviders: Set<string>;
  /** Local providers the catalog lists but discovery did not find. */
  localProvidersDown?: Set<string>;
  /** Research profiles; when present, routing becomes evidence-aware. */
  research?: ProfileIndex | null;
  /** Trained ranker; when present, `learned` ordering is available. */
  ranker?: RouterRanker | null;
  /** Chance and cost predictions; when present, Smart ranks by expected value. */
  value?: ValueRouter | null;
  /** Passive endpoint measurements; without them latency/throughput sorts rank missing last. */
  stats?: EndpointStatsStore | null;
  /** Compare top 3 picks by task, rebuilt after each label write. See decision 0024. */
  preferences?: PreferenceIndex | null;
  /** The policy as loaded, before benchmark winner rules are put in front. See decision 0035. */
  basePolicy?: PolicyConfig;
}

export interface CatalogApiDeps {
  routing: RoutingDeps;
  clock: Clock;
  /** Recent request history, for provider health (decision 0038). */
  requestLog?: Pick<RequestLogStore, "listRequestSamples">;
}

/** Health reads at most this many recent requests. */
const HEALTH_SAMPLE_LIMIT = 2_000;

const explainBody = z.object({
  model: z.string().min(1),
  models: z.array(z.string().min(1)).optional(),
  provider: providerPreferencesSchema.optional(),
  max_tokens: z.number().int().min(1).max(1_000_000).optional(),
  messages: z.array(z.object({ role: z.string(), content: z.string() })).optional(),
  hasTools: z.boolean().optional(),
  hasImages: z.boolean().optional(),
  hasJsonSchema: z.boolean().optional(),
  assumeAvailable: z.boolean().optional(),
});

const recommendationBody = z.object({
  prompt: z.string().max(300_000).optional(),
  messages: z.array(z.object({ role: z.string(), content: z.unknown() })).max(100).optional(),
  inputModalities: z.array(modalitySchema).max(5).optional(),
  usesTools: z.boolean().optional(),
  tools: z.array(z.unknown()).max(100).optional(),
  structuredOutput: z.boolean().optional(),
  response_format: z.object({ type: z.string() }).optional(),
  max_tokens: z.number().int().min(1).max(1_000_000).optional(),
  max_completion_tokens: z.number().int().min(1).max(1_000_000).optional(),
  provider: providerPreferencesSchema.optional(),
  /** A chat answer or work by a coding agent; guessed from the text when absent. */
  work: z.enum(["chat", "agent"]).optional(),
  /** What the user can use. Only the three picks follow it. */
  access: z.array(z.enum(ACCESS)).max(ACCESS.length).optional(),
}).refine((body) => Boolean(body.prompt?.trim() || body.messages?.length), {
  message: "Enter a prompt or supply messages.",
});

/**
 * The complete catalog in the console contract. Shared by the Admin API route
 * and `npm run catalog:export`, so a local download and an API download cannot
 * diverge. No provider key is included; `secretName` only names the variable.
 */
export function buildCatalogExport(
  catalog: CatalogIndex,
  configured: ReadonlySet<string>,
  now: number,
): CatalogExport {
  const models = catalog.listModels().map((model) => toConsoleModel(model, catalog, configured));
  const endpoints = catalog
    .listModels()
    .flatMap((model) => catalog.getEndpoints(model.id))
    .map((endpoint) => toConsoleEndpoint(endpoint, catalog, configured));
  const providers = toConsoleProviders(catalog, configured);

  return {
    exportedAt: now,
    catalogVersion: catalog.version,
    generatedAt: catalog.generatedAt,
    source: catalog.source,
    counts: { providers: providers.length, models: models.length, endpoints: endpoints.length },
    providers,
    models,
    endpoints,
  };
}

/**
 * Catalog-backed routes. Without a loaded snapshot they return empty listings
 * (so the console renders its empty state) and explain returns 503.
 */
export function createCatalogApi(deps: CatalogApiDeps): Hono {
  const app = new Hono();

  app.get("/admin/api/models", (c) => {
    const catalog = deps.routing.catalog;
    if (!catalog) return c.json({ items: [], total: 0, nextCursor: null });

    const q = (c.req.query("q") ?? "").trim().toLowerCase();
    const ready = c.req.query("ready") !== "0";
    const free = c.req.query("free") === "1";
    const tools = c.req.query("tools") === "1";
    const vision = c.req.query("vision") === "1";
    const reasoning = c.req.query("reasoning") === "1";
    const providerFilter = c.req.query("provider") ?? "";
    const sort = c.req.query("sort") ?? "relevance";
    const limit = Math.min(200, Math.max(1, Number(c.req.query("limit") ?? 60)));
    const cursor = Math.max(0, Number(c.req.query("cursor") ?? 0) || 0);

    let models = catalog.listModels().filter((model) => (q ? matchesQuery(model, q) : true));
    if (ready || free || tools || vision || reasoning || providerFilter) {
      models = models.filter((model) => {
        const endpoints = catalog.getEndpoints(model.id);
        if (ready && !endpoints.some((endpoint) => isReady(endpoint, deps.routing.configuredProviders))) return false;
        if (free && !endpoints.some((endpoint) => endpoint.pricing.promptPico === 0 && endpoint.pricing.completionPico === 0)) return false;
        if (tools && model.research?.facts.tools !== true && !endpoints.some((endpoint) => endpoint.supportedParameters.includes("tools"))) return false;
        if (vision && !model.modalities.input.includes("image")) return false;
        if (reasoning && model.research?.facts.reasoning_mode_supported !== true && !endpoints.some((endpoint) => endpoint.supportedParameters.includes("reasoning"))) return false;
        if (providerFilter && !endpoints.some((endpoint) => endpoint.providerId === providerFilter)) return false;
        return true;
      });
    }

    const mapped = models.map((model) => toConsoleModel(model, catalog, deps.routing.configuredProviders));
    mapped.sort((a, b) => {
      if (sort === "price") return (a.publishedPrice?.input ?? Infinity) - (b.publishedPrice?.input ?? Infinity) || a.id.localeCompare(b.id);
      if (sort === "context") return b.contextWindow - a.contextWindow || a.id.localeCompare(b.id);
      if (sort === "newest") return b.releasedAt - a.releasedAt || a.id.localeCompare(b.id);
      return a.id.localeCompare(b.id);
    });

    const page = mapped.slice(cursor, cursor + limit);
    return c.json({
      items: page,
      total: mapped.length,
      nextCursor: cursor + limit < mapped.length ? String(cursor + limit) : null,
    });
  });

  app.get("/admin/api/models/:id/endpoints", (c) => {
    const catalog = deps.routing.catalog;
    if (!catalog) return c.json([]);
    const model = catalog.getModel(decodeURIComponent(c.req.param("id")));
    if (!model) throw GatewayError.notFound("Model not found.");
    const endpoints = catalog
      .getEndpoints(model.id)
      .map((endpoint) => toConsoleEndpoint(endpoint, catalog, deps.routing.configuredProviders));
    return c.json(endpoints);
  });

  app.get("/admin/api/models/:id", (c) => {
    const catalog = deps.routing.catalog;
    if (!catalog) throw GatewayError.notFound("Model not found.");
    const model = catalog.getModel(decodeURIComponent(c.req.param("id")));
    if (!model) throw GatewayError.notFound("Model not found.");
    return c.json(toConsoleModel(model, catalog, deps.routing.configuredProviders));
  });

  app.get("/admin/api/providers", async (c) => {
    const catalog = deps.routing.catalog;
    if (!catalog) return c.json([]);
    const providers = toConsoleProviders(catalog, deps.routing.configuredProviders);
    if (!deps.requestLog) return c.json(providers);
    const samples = await deps.requestLog.listRequestSamples(deps.clock.now() - 86_400_000, HEALTH_SAMPLE_LIMIT).catch(() => []);
    const health = new Map(providerHealth(samples).map((row) => [row.providerId, row]));
    return c.json(providers.map((provider) => {
      const row = health.get(provider.id);
      if (!row) return { ...provider, health: null };
      // Real failures outrank the catalog's own status; a key-less provider stays "missing key".
      const status = provider.status === "missing_key" ? provider.status
        : row.label === "failing" ? "paused" as const
        : row.label === "degraded" ? "degraded" as const
        : provider.status;
      return { ...provider, status, health: { label: row.label, summary: row.summary } };
    }));
  });

  app.get("/admin/api/catalog/workflows", (c) => c.json(deps.routing.catalog?.workflows ?? []));

  /**
   * Complete catalog download for Settings → Data & privacy. Unlike the model
   * listing this ignores filters and pagination: every canonical model, every
   * provider offering and every provider in one JSON document.
   */
  app.get("/admin/api/catalog/export", (c) => {
    const catalog = deps.routing.catalog;
    if (!catalog) {
      throw new GatewayError("not_configured", "The catalog is not loaded yet. Run `npm run catalog:sync`.", 503);
    }
    return c.json(buildCatalogExport(catalog, deps.routing.configuredProviders, deps.clock.now()));
  });

  app.post("/admin/api/routing/recommend", async (c) => {
    const catalog = deps.routing.catalog;
    if (!catalog) throw new GatewayError("not_configured", "The routing catalog is not loaded.", 503);
    const result = recommendationBody.safeParse(await c.req.json().catch(() => null));
    if (!result.success) {
      const issue = result.error.issues[0];
      throw GatewayError.badRequest(issue?.message ?? "Invalid request.", issue?.path.join("."));
    }
    const body = result.data;
    const parts = body.messages?.map((message) => ({ role: message.role, ...inspectMessageContent(message.content) })) ?? [];
    const messages = parts.length ? parts.map((message) => ({ role: message.role, content: message.text }))
      : [{ role: "user", content: body.prompt ?? "" }];
    const inputModalities = [...new Set([...(body.inputModalities ?? []), ...parts.flatMap((message) => message.modalities)])];
    const maxTokens = body.max_completion_tokens ?? body.max_tokens;
    const inlineGeminiMedia = inputModalities.some((modal) => modal === "video" || modal === "pdf")
      && Boolean(parseGeminiMedia(body.messages));
    const text = [...messages].reverse().find((message) => message.role === "user")?.content ?? "";
    const guessed = body.tools?.length ? (isAgentTools(body.tools) ? "agent" : "chat")
      : body.usesTools && assessRequest(messages, classify({ messages })).evidenceCategory === "code" ? "agent" : guessWork(text);
    const work = { kind: body.work ?? guessed, guessed: body.work === undefined };
    // An agent's task is a coding task, also when its text says so in no way the assessment knows.
    const taskOverride = work.kind === "agent" ? "code" as const : undefined;
    const request: RouteRequest = {
      model: "router/smart", messages, inputModalities, hasImages: inputModalities.includes("image"),
      // An agent can only work with a model that calls tools.
      hasTools: body.usesTools === true || Boolean(body.tools?.length) || work.kind === "agent",
      agentWork: work.kind === "agent",
      ...(taskOverride ? { taskOverride } : {}),
      hasJsonSchema: body.structuredOutput === true || ["json_schema", "json_object"].includes(body.response_format?.type ?? ""),
      ...(inlineGeminiMedia ? { inlineGeminiMedia } : {}),
      ...(body.provider ? { provider: body.provider } : {}),
      ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
    };
    // Preview always ranks quality/cost itself. Provider allowlists and price
    // limits still apply, but a legacy sort cannot switch off recommendations.
    if (request.provider?.sort) {
      const { sort: _sort, ...constraints } = request.provider;
      void _sort;
      request.provider = constraints;
    }
    const stats = deps.routing.stats ? await statsForCatalog(catalog, deps.routing.stats) : undefined;
    const context: RouteContext = {
      catalog, policy: deps.routing.policy, configuredProviders: deps.routing.configuredProviders,
      ...(deps.routing.research ? { research: deps.routing.research } : {}),
      ...(deps.routing.preferences ? { preferences: deps.routing.preferences } : {}),
      ...(deps.routing.value ? { value: deps.routing.value } : {}),
      ...(stats ? { stats } : {}),
      seed: 1, now: deps.clock.now(),
    };
    const assessment = assessRequest(messages, parseRequest(request, context.policy).features, {
      modalities: inputModalities, ...(maxTokens !== undefined ? { maxTokens } : {}),
      ...(taskOverride ? { override: taskOverride } : {}),
    });
    const recommend = (planningContext: RouteContext) => {
      try {
        return planRoute(request, planningContext).trace.recommendations ?? [];
      } catch (error) {
        if (error instanceof GatewayError && error.status === 404) return [];
        throw error;
      }
    };
    const available = recommend(context);
    const overall = recommend({ ...context, assumeAvailable: true });
    const native = assessment.modalities.some((modality) => modality === "video" || modality === "pdf")
      ? recommend({ ...context, assumeAvailable: true, previewNative: true }).filter((option) => option.surface === "native") : [];
    const notes: string[] = [];
    if (!available.length) notes.push("No configured provider option meets all requirements.");
    if (!overall.length && !native.length) notes.push("The catalog has no matching route for these requirements.");
    if (native.length) notes.push("For these Gemini options, provide inline base64 PDF or video data to execute through the gateway.");
    if (overall.some((option) => !option.configured)) notes.push("Some catalog options require a provider key or local runtime.");
    const ranked = (utility: UtilityPreset, everything: boolean) => recommend({
      ...context, assumeAvailable: everything, recommendationLimit: Infinity,
      policy: { ...context.policy, defaults: { ...context.policy.defaults, utility } },
    });
    const isLocal = (providerId: string) => catalog.getProvider(providerId)?.kind === "local";
    const { picks, outside } = choosePicks({
      best: ranked(PICK_UTILITY.best, true), value: ranked(PICK_UTILITY.value, true), available: ranked(PICK_UTILITY.value, false),
      isLocal, localRunning: [...deps.routing.configuredProviders].some(isLocal), access: body.access ?? [],
    });
    return c.json({ assessment, work, picks, outside, available, overall, native, notes });
  });

  app.post("/admin/api/routing/explain", async (c) => {
    const catalog = deps.routing.catalog;
    if (!catalog) {
      throw new GatewayError("not_configured", "The catalog is not loaded yet. Run `npm run catalog:sync`.", 503);
    }
    const raw = await c.req.json().catch(() => null);
    const parsed = explainBody.safeParse(raw ?? {});
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw GatewayError.badRequest(issue?.message ?? "Invalid request body.", issue?.path.join("."));
    }
    const body = parsed.data;
    const stats = deps.routing.stats ? await statsForCatalog(catalog, deps.routing.stats) : undefined;
    const assumeAvailable = body.assumeAvailable ?? deps.routing.configuredProviders.size === 0;
    const plan = planRoute(body, {
      catalog,
      policy: deps.routing.policy,
      configuredProviders: deps.routing.configuredProviders,
      ...(assumeAvailable ? { assumeAvailable: true } : {}),
      ...(deps.routing.localProvidersDown ? { localProvidersDown: deps.routing.localProvidersDown } : {}),
      ...(deps.routing.research ? { research: deps.routing.research } : {}),
      ...(deps.routing.preferences ? { preferences: deps.routing.preferences } : {}),
      ...(deps.routing.ranker ? { ranker: deps.routing.ranker } : {}),
      ...(deps.routing.value ? { value: deps.routing.value } : {}),
      ...(stats ? { stats } : {}),
      seed: Number.parseInt(hashString(JSON.stringify(body)), 16) || 1,
      now: deps.clock.now(),
    });
    return c.json(toConsoleTrace(plan, catalog));
  });

  /**
   * OpenRouter model detail. Routing variants (`:nitro`, `:floor`, `:exacto`)
   * resolve to the base entry; catalog variants must exist or the id is a 404.
   */
  app.get("/api/v1/model/:author/:slug", (c) => {
    const catalog = deps.routing.catalog;
    if (!catalog) throw GatewayError.notFound("Model not found.");
    const ref = parseModelRef(`${c.req.param("author")}/${c.req.param("slug")}`);
    const model = catalog.getModel(ref.catalogId);
    if (!model) throw GatewayError.notFound(`Model ${ref.baseId} not found.`);
    return c.json({ data: toOpenRouterModel(model, catalog) });
  });

  /**
   * OpenRouter provider endpoints for a model. An unknown model is not an
   * error here: the documented behavior is `endpoints: []`.
   */
  app.get("/api/v1/models/:author/:slug/endpoints", (c) => {
    const catalog = deps.routing.catalog;
    const ref = parseModelRef(`${c.req.param("author")}/${c.req.param("slug")}`);
    const model = catalog?.getModel(ref.catalogId) ?? null;
    if (!catalog || !model) {
      return c.json({ data: { id: ref.baseId, endpoints: [] } });
    }
    return c.json({
      data: {
        ...toOpenRouterModel(model, catalog),
        endpoints: catalog.getEndpoints(model.id).map((endpoint) => toOpenRouterEndpoint(endpoint, catalog)),
      },
    });
  });

  app.get("/api/v1/models", (c) => {
    const catalog = deps.routing.catalog;
    const accepts = openRouterOutputFilter(c.req.query("output_modalities"));
    const offset = catalogPageInteger(c.req.query("offset"), "offset", 0, 0, Number.MAX_SAFE_INTEGER);
    const limitValue = c.req.query("limit");
    const paginated = limitValue !== undefined || c.req.query("offset") !== undefined;
    const limit = catalogPageInteger(limitValue, "limit", 500, 1, 1_000);
    if (!catalog) return c.json({ data: [], total_count: 0, total: 0, links: { next: null } });
    const available = c.req.query("available") === "true" || c.req.query("available") === "1";
    const capability = parseCapabilityFilter(c.req.query("capability"));
    const q = (c.req.query("q") ?? "").trim().toLowerCase();

    let models = catalog.listModels().filter(accepts);
    if (available) {
      models = models.filter((model) =>
        catalog.getEndpoints(model.id).some((endpoint) => isReady(endpoint, deps.routing.configuredProviders)),
      );
    }
    if (capability) models = models.filter((model) => hasModelCapability(model, catalog, capability));
    if (q) models = models.filter((model) => matchesQuery(model, q));
    sortModelsByDefaultRank(models, catalog, deps.routing.research ?? null, capability);
    let next: string | null = null;
    if (paginated && offset + limit < models.length) {
      const query = new URL(c.req.url).searchParams;
      query.set("offset", String(offset + limit));
      query.set("limit", String(limit));
      next = `/api/v1/models?${query}`;
    }

    return c.json({
      data: (paginated ? models.slice(offset, offset + limit) : models).map((model) => toOpenRouterModel(model, catalog)),
      total_count: models.length,
      total: models.length,
      links: { next },
    });
  });

  app.get("/api/v1/models/count", (c) => {
    const accepts = openRouterOutputFilter(c.req.query("output_modalities"));
    const count = deps.routing.catalog?.listModels().filter(accepts).length ?? 0;
    return c.json({ data: { count } });
  });

  app.get("/api/v1/providers", (c) => {
    const providers = deps.routing.catalog?.listProviders() ?? [];
    return c.json({
      data: providers.sort((a, b) => a.id.localeCompare(b.id)).map(({ name, id }) => ({
        name, slug: id, privacy_policy_url: null,
      })),
    });
  });

  app.get("/api/v1/endpoints/zdr", (c) => {
    const catalog = deps.routing.catalog;
    if (!catalog) return c.json({ data: [] });
    const data = catalog.listModels().flatMap((model) => {
      const research = deps.routing.research?.get(model.id) ?? null;
      const status = model.research?.facts.status;
      if (lifecycleRejection(status === "retired" || status === "deprecated" || status === "active"
        ? status : research?.lifecycleStatus, {})) return [];
      return catalog.getEndpoints(model.id).flatMap((endpoint) => {
        const provider = catalog.getProvider(endpoint.providerId);
        if (endpoint.status !== "active" || provider?.dataPolicy.retention !== "none" ||
          dataPolicyRejection({ zdr: true, denyCollection: true, provider, research })) return [];
        return [toOpenRouterZdrEndpoint(endpoint, model, catalog)];
      });
    });
    return c.json({ data });
  });

  return app;
}

const publicOutputModalities = new Set([
  "text", "image", "embeddings", "audio", "video", "rerank", "decisions", "speech", "transcription",
]);

function openRouterOutputFilter(value: string | undefined): (model: CatalogModel) => boolean {
  const normalized = value?.trim().toLowerCase() || "text";
  if (normalized === "all") return () => true;
  const requested = new Set(normalized.split(",").map((part) => part.trim()));
  const invalid = [...requested].find((modality) => !publicOutputModalities.has(modality));
  if (invalid !== undefined) {
    throw GatewayError.badRequest(`Invalid output modality ${JSON.stringify(invalid)}.`, "output_modalities");
  }
  return (model) => openRouterOutputModalities(model).some((modality) => requested.has(modality));
}

function openRouterOutputModalities(model: CatalogModel): readonly string[] {
  return model.research?.facts.output_embedding === true ? ["embeddings"] : model.modalities.output;
}

function catalogPageInteger(value: string | undefined, field: string, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw GatewayError.badRequest(`Expected an integer from ${min} to ${max}.`, field);
  }
  return parsed;
}

async function statsForCatalog(
  catalog: CatalogIndex,
  store: EndpointStatsStore,
): Promise<ReadonlyMap<string, import("../router/stats").EndpointStat>> {
  const ids = catalog.listModels().flatMap((model) => catalog.getEndpoints(model.id).map((endpoint) => endpoint.id));
  return store.list(ids);
}

function matchesQuery(model: CatalogModel, q: string): boolean {
  return model.id.toLowerCase().includes(q) || model.name.toLowerCase().includes(q);
}

type PublicCapability = "tools" | "json" | "reasoning" | "vision";
const PUBLIC_CAPABILITIES = new Set<PublicCapability>(["tools", "json", "reasoning", "vision"]);
const FLAGSHIP_AUTHORS = new Set([
  "openai",
  "anthropic",
  "google",
  "deepseek",
  "xai",
  "x-ai",
  "meta-llama",
  "qwen",
  "mistralai",
]);
const SIZE_CLASS_RANK: Record<NonNullable<CatalogModel["sizeClass"]>, number> = {
  frontier: 5,
  large: 4,
  medium: 3,
  small: 2,
  tiny: 1,
};

/**
 * Capability-specific curated benchmark leaders so filtering by `tools`,
 * `json`, `reasoning`, or `vision` surfaces distinct top specialists on page 1
 * instead of repeating identical overall leaders across every tab.
 */
const CAPABILITY_SPOTLIGHT: Record<PublicCapability, ReadonlyMap<string, number>> = {
  tools: new Map([
    ["anthropic/claude-sonnet-4-5", 0],
    ["openai/gpt-5.2-codex", 1],
    ["anthropic/claude-opus-4-6", 2],
    ["alibaba/qwen3-coder-480b-a35b-instruct", 3],
    ["deepseek/deepseek-v3.2", 4],
    ["openai/gpt-4.1", 5],
  ]),
  json: new Map([
    ["openai/gpt-5.2", 0],
    ["anthropic/claude-haiku-4-5", 1],
    ["google/gemini-2.5-flash", 2],
    ["openai/gpt-4o", 3],
    ["deepseek/deepseek-v3", 4],
    ["mistral/mistral-large-latest", 5],
  ]),
  reasoning: new Map([
    ["openai/o3", 0],
    ["deepseek/deepseek-r1", 1],
    ["openai/o4-mini", 2],
    ["google/gemini-2.5-pro", 3],
    ["moonshotai/kimi-k2-thinking", 4],
    ["anthropic/claude-3-7-sonnet-20250219", 5],
  ]),
  vision: new Map([
    ["anthropic/claude-sonnet-4-6", 0],
    ["alibaba/qwen3-vl-235b-a22b-instruct", 1],
    ["alibaba/qwen3-vl-plus", 2],
    ["meta/llama-4-maverick", 3],
    ["mistral/mistral-large-2512", 4],
    ["openai/gpt-4o-mini", 5],
  ]),
};

function parseCapabilityFilter(value: string | undefined): PublicCapability | null {
  const normalized = value?.trim().toLowerCase();
  if (!normalized || normalized === "all") return null;
  if (!PUBLIC_CAPABILITIES.has(normalized as PublicCapability)) {
    throw GatewayError.badRequest(
      `Invalid capability filter ${JSON.stringify(normalized)}.`,
      "capability",
    );
  }
  return normalized as PublicCapability;
}

function hasModelCapability(model: CatalogModel, catalog: CatalogIndex, capability: PublicCapability): boolean {
  const facts = model.research?.facts;
  const endpoints = catalog.getEndpoints(model.id);
  switch (capability) {
    case "tools":
      return facts?.tools === true || endpoints.some((endpoint) => endpoint.supportedParameters.includes("tools"));
    case "json":
      return (
        facts?.json_schema_outputs === true ||
        endpoints.some((endpoint) => endpoint.supportedParameters.includes("response_format"))
      );
    case "reasoning":
      return (
        facts?.reasoning_mode_supported === true ||
        endpoints.some((endpoint) => endpoint.supportedParameters.includes("reasoning"))
      );
    case "vision":
      return (
        model.modalities.input.includes("image") ||
        endpoints.some((endpoint) => endpoint.inputModalities?.includes("image"))
      );
  }
}

interface DefaultRankKey {
  synthetic: number;
  hasEmpirical: number;
  empiricalScore: number;
  priorScore: number;
  flagshipAuthor: number;
  sizeRank: number;
  hasEndpoints: number;
}

function buildRankKey(model: CatalogModel, catalog: CatalogIndex, research: ProfileIndex | null): DefaultRankKey {
  const synthetic = model.id.startsWith("~") ? 1 : 0;
  const profile = research?.get(model.id) ?? null;
  const categories = profile ? Object.values(profile.categories) : [];
  const observed = categories.filter(([, evidence]) => evidence >= 2);
  const inlineScores = model.research?.scores ? Object.values(model.research.scores) : [];

  const empiricalSamples: number[] = observed.map(([affinity]) => affinity);
  for (const score of inlineScores) empiricalSamples.push(score.lower);
  if (model.research?.codeObservation) {
    empiricalSamples.push(model.research.codeObservation.percent / 100);
  }

  const empiricalScore =
    empiricalSamples.length > 0
      ? empiricalSamples.reduce((sum, val) => sum + val, 0) / empiricalSamples.length
      : 0;
  const priorScore =
    categories.length > 0
      ? categories.reduce((sum, [affinity]) => sum + affinity, 0) / categories.length
      : 0;
  const author = model.author.toLowerCase();

  return {
    synthetic,
    hasEmpirical: empiricalSamples.length > 0 ? 1 : 0,
    empiricalScore,
    priorScore,
    flagshipAuthor: FLAGSHIP_AUTHORS.has(author) ? 1 : 0,
    sizeRank: model.sizeClass ? SIZE_CLASS_RANK[model.sizeClass] : 0,
    hasEndpoints: catalog.getEndpoints(model.id).length > 0 ? 1 : 0,
  };
}

/**
 * Default catalog ordering: puts real-world benchmarked canonical models first,
 * prioritizes capability specialists when a category filter is active, falls
 * back to research priors, major providers, and size class, and always pushes
 * synthetic `~`-prefixed rows behind standard catalog models.
 */
function sortModelsByDefaultRank(
  models: CatalogModel[],
  catalog: CatalogIndex,
  research: ProfileIndex | null,
  capability: PublicCapability | null,
): void {
  const spotlight = capability ? CAPABILITY_SPOTLIGHT[capability] : null;
  const keys = new Map<string, DefaultRankKey>();
  for (const model of models) {
    keys.set(model.id, buildRankKey(model, catalog, research));
  }
  models.sort((a, b) => {
    if (spotlight) {
      const sa = spotlight.get(a.id);
      const sb = spotlight.get(b.id);
      if (sa !== undefined || sb !== undefined) {
        if (sa === undefined) return 1;
        if (sb === undefined) return -1;
        return sa - sb;
      }
    }
    const ka = keys.get(a.id)!;
    const kb = keys.get(b.id)!;
    if (ka.synthetic !== kb.synthetic) return ka.synthetic - kb.synthetic;
    if (ka.hasEmpirical !== kb.hasEmpirical) return kb.hasEmpirical - ka.hasEmpirical;
    if (ka.empiricalScore !== kb.empiricalScore) return kb.empiricalScore - ka.empiricalScore;
    if (ka.flagshipAuthor !== kb.flagshipAuthor) return kb.flagshipAuthor - ka.flagshipAuthor;
    if (ka.priorScore !== kb.priorScore) return kb.priorScore - ka.priorScore;
    if (ka.sizeRank !== kb.sizeRank) return kb.sizeRank - ka.sizeRank;
    if (ka.hasEndpoints !== kb.hasEndpoints) return kb.hasEndpoints - ka.hasEndpoints;
    return a.id.localeCompare(b.id);
  });
}

function isReady(endpoint: CatalogEndpoint, configured: ReadonlySet<string>): boolean {
  // `local: true` in the catalog only says the provider *can* be local. It is
  // ready when discovery found its runtime and the caller added it to the set.
  return endpoint.status === "active" && configured.has(endpoint.providerId);
}

function toConsoleModel(model: CatalogModel, catalog: CatalogIndex, configured: ReadonlySet<string>): Model {
  const endpoints = catalog.getEndpoints(model.id);
  const ready = endpoints.some((endpoint) => isReady(endpoint, configured));
  const pricing = catalog.cheapestEndpoint(model.id)?.pricing;
  const facts = model.research?.facts;
  const inputPrice = typeof facts?.input_price === "number" ? facts.input_price : pricing ? perMillion(pricing.promptPico) : null;
  const outputPrice = typeof facts?.output_price === "number" ? facts.output_price : pricing ? perMillion(pricing.completionPico) : null;
  const capabilities = new Set<Model["capabilities"][number]>();
  for (const endpoint of endpoints) {
    if (endpoint.supportedParameters.includes("tools")) capabilities.add("tools");
    if (endpoint.supportedParameters.includes("reasoning")) capabilities.add("reasoning");
    if (endpoint.supportedParameters.includes("response_format")) capabilities.add("json");
  }
  if (model.modalities.input.includes("image")) capabilities.add("vision");
  if (facts?.tools === true) capabilities.add("tools");
  if (facts?.reasoning_mode_supported === true) capabilities.add("reasoning");
  if (facts?.json_schema_outputs === true) capabilities.add("json");
  if (facts?.output_embedding === true) capabilities.add("embedding");
  const maxOutput = endpoints.reduce<number | null>(
    (max, endpoint) => (endpoint.maxCompletionTokens ? Math.max(max ?? 0, endpoint.maxCompletionTokens) : max),
    null,
  );
  return {
    id: model.id,
    author: model.author,
    slug: model.id.includes("/") ? model.id.split("/").slice(1).join("/") : model.id,
    name: model.name,
    description: null,
    contextWindow: model.contextLength,
    maxOutput: typeof facts?.max_output_tokens === "number" ? facts.max_output_tokens : maxOutput,
    capabilities: [...capabilities].sort(),
    inputPricePerMTok: inputPrice ?? 0,
    outputPricePerMTok: outputPrice ?? 0,
    publishedPrice: { input: inputPrice, output: outputPrice },
    providerCount: new Set(endpoints.map((endpoint) => endpoint.providerId)).size,
    ready,
    tier: consoleTier(model),
    releasedAt: typeof facts?.release_date === "string" ? Date.parse(facts.release_date) || 0 : 0,
    family: model.family ?? null,
    modalities: { input: [...model.modalities.input], output: [...model.modalities.output] },
    openWeights: model.openWeights ?? null,
    aliases: [...model.aliases],
    ...(model.research ? { research: model.research } : {}),
  };
}

function toConsoleProviders(catalog: CatalogIndex, configured: ReadonlySet<string>): Provider[] {
  const counts = new Map<string, number>();
  for (const model of catalog.listModels()) {
    for (const endpoint of catalog.getEndpoints(model.id)) {
      counts.set(endpoint.providerId, (counts.get(endpoint.providerId) ?? 0) + 1);
    }
  }
  return catalog
    .listProviders()
    .map((provider) => {
      const ready = configured.has(provider.id);
      return {
        id: provider.id,
        name: provider.name,
        kind: provider.kind === "local" ? ("local" as const) : ("cloud" as const),
        status: ready ? ("ready" as const) : ("missing_key" as const),
        keySet: ready,
        keyTail: null,
        modelCount: counts.get(provider.id) ?? 0,
        docsUrl: null,
        secretName: provider.auth.envVar,
        baseUrl: provider.baseUrl,
        dataPolicy: {
          trainsOnData: provider.dataPolicy.trainsOnData,
          retention: provider.dataPolicy.retention,
          zdr: provider.dataPolicy.zdr,
        },
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

function toConsoleEndpoint(endpoint: CatalogEndpoint, catalog: CatalogIndex, configured: ReadonlySet<string>): Endpoint {
  return {
    id: endpoint.id,
    modelId: endpoint.modelId,
    providerId: endpoint.providerId,
    providerName: catalog.getProvider(endpoint.providerId)?.name ?? endpoint.providerId,
    providerModelId: endpoint.upstreamModelId,
    contextWindow: endpoint.contextLength,
    inputPricePerMTok: perMillion(endpoint.pricing.promptPico),
    outputPricePerMTok: perMillion(endpoint.pricing.completionPico),
    quantization: endpoint.quantization ?? null,
    status: isReady(endpoint, configured) ? (endpoint.status === "active" ? "ready" : "degraded") : "paused",
    local: endpoint.local === true,
    latencyMs: 0,
    maxCompletionTokens: endpoint.maxCompletionTokens ?? null,
    cacheReadPricePerMTok:
      endpoint.pricing.cacheReadPico === undefined ? null : perMillion(endpoint.pricing.cacheReadPico),
    cacheWritePricePerMTok:
      endpoint.pricing.cacheWritePico === undefined ? null : perMillion(endpoint.pricing.cacheWritePico),
    requestPricePerMTok:
      endpoint.pricing.requestPico === undefined ? null : perMillion(endpoint.pricing.requestPico),
    supportedParameters: [...endpoint.supportedParameters],
    source: {
      name: endpoint.source.name,
      confidence: endpoint.source.confidence,
      fetchedAt: endpoint.source.fetchedAt,
    },
  };
}

function toOpenRouterEndpoint(endpoint: CatalogEndpoint, catalog: CatalogIndex) {
  return {
    name: catalog.getProvider(endpoint.providerId)?.name ?? endpoint.providerId,
    provider_name: catalog.getProvider(endpoint.providerId)?.name ?? endpoint.providerId,
    context_length: endpoint.contextLength,
    pricing: {
      prompt: perToken(endpoint.pricing.promptPico),
      completion: perToken(endpoint.pricing.completionPico),
      ...(endpoint.pricing.requestPico !== undefined
        ? { request: perToken(endpoint.pricing.requestPico) }
        : {}),
    },
    max_completion_tokens: endpoint.maxCompletionTokens ?? null,
    supported_parameters: [...endpoint.supportedParameters].sort(),
    quantization: endpoint.quantization ?? null,
    status: endpoint.status === "active" ? "operational" : "degraded",
    uptime_last_30m: null,
  };
}

function toOpenRouterZdrEndpoint(endpoint: CatalogEndpoint, model: CatalogModel, catalog: CatalogIndex) {
  const detail = toOpenRouterEndpoint(endpoint, catalog);
  return {
    ...detail,
    name: `${detail.provider_name}: ${model.name}`,
    model_id: model.id,
    model_name: model.name,
    tag: endpoint.providerId,
    pricing: {
      ...detail.pricing,
      ...(endpoint.pricing.cacheReadPico === undefined ? {} : { input_cache_read: perToken(endpoint.pricing.cacheReadPico) }),
      ...(endpoint.pricing.cacheWritePico === undefined ? {} : { input_cache_write: perToken(endpoint.pricing.cacheWritePico) }),
    },
    service_tier: null,
    max_prompt_tokens: null,
    // Discovery advertises only capabilities this gateway has verified.
    supports_tool_choice: { none: false, auto: false, required: false, function: false },
    supports_implicit_caching: false,
    supports_diarization: false,
    native_tools: {},
    status: 0,
    uptime_last_5m: null,
    uptime_last_1d: null,
    latency_last_30m: null,
    throughput_last_30m: null,
    safety_retention: false,
  };
}

/** Converts integer pico-USD per token to the USD-per-token string the API uses. */
function perToken(picoPerToken: number): string {
  return (picoPerToken / 1_000_000_000_000).toString();
}

export function toConsoleTrace(plan: RoutingPlan, catalog: CatalogIndex): RoutingTrace {
  const selected = plan.attempts[0]!;
  const recommendation = plan.trace.recommendations?.find((option) => option.modelId === selected.modelId && option.providerId === selected.providerId);
  return {
    // A synthetic explain trace has no wall-clock event of its own. Deriving
    // both fields from the request seed keeps identical explain calls
    // byte-identical, which is what a decision trace is supposed to be.
    id: `trace-${plan.trace.seed.toString(16)}`,
    createdAt: 0,
    selected: toCandidate(selected, catalog, recommendation?.reasoning.join(" ") ?? selected.reason, recommendation?.estimatedCostUsd),
    fallbacks: plan.attempts.slice(1).map((attempt) => toCandidate(attempt, catalog, attempt.reason)),
    filtered: plan.trace.filtered.map((entry) => {
      const endpoint = catalog.getEndpoint(entry.endpointId);
      if (!endpoint) {
        return {
          modelId: entry.modelId,
          modelName: entry.modelId,
          tier: "medium",
          providerId: entry.providerId,
          providerName: entry.providerId,
          estimatedCostUsd: 0,
          latencyMs: 0,
          reason: entry.reason,
        };
      }
      return {
        modelId: endpoint.modelId,
        modelName: catalog.getModel(endpoint.modelId)?.name ?? endpoint.modelId,
        tier: consoleTier(catalog.getModel(endpoint.modelId)),
        providerId: endpoint.providerId,
        providerName: catalog.getProvider(endpoint.providerId)?.name ?? endpoint.providerId,
        estimatedCostUsd: estimateCost(endpoint),
        latencyMs: 0,
        reason: entry.reason,
      };
    }),
    signals: signalsFor(plan),
    rulesApplied: plan.trace.rulesApplied,
  };
}

function toCandidate(attempt: RouteAttempt, catalog: CatalogIndex, reason: string | null, estimatedCost?: number | null): TraceCandidate {
  const model = catalog.getModel(attempt.modelId);
  return {
    modelId: attempt.modelId,
    modelName: model?.name ?? attempt.modelId,
    tier: consoleTier(model),
    providerId: attempt.providerId,
    providerName: catalog.getProvider(attempt.providerId)?.name ?? attempt.providerId,
    estimatedCostUsd: estimatedCost === undefined ? estimateCost(catalog.getEndpoint(attempt.endpointId)) : estimatedCost,
    latencyMs: 0,
    reason,
  };
}

function consoleTier(model: CatalogModel | null | undefined): "small" | "medium" | "large" {
  switch (model?.sizeClass) {
    case "tiny":
    case "small":
      return "small";
    case "large":
    case "frontier":
      return "large";
    default:
      return "medium";
  }
}

function perMillion(picoPerToken: number): number {
  if (!Number.isFinite(picoPerToken)) return 0;
  return Math.round((picoPerToken / 1_000_000) * 1_000_000) / 1_000_000;
}

function estimateCost(endpoint: CatalogEndpoint | null): number {
  if (!endpoint) return 0;
  return Math.round(((500 * endpoint.pricing.promptPico + 100 * endpoint.pricing.completionPico) / 1_000_000_000_000) * 1_000_000) / 1_000_000;
}

function signalsFor(plan: RoutingPlan): RoutingTrace["signals"] {
  const signals = new Set<RoutingTrace["signals"][number]>();
  if (plan.trace.features.hasImages) signals.add("image");
  if (plan.trace.features.hasTools) signals.add("tools");
  if (plan.trace.features.promptTokensEst < 400) signals.add("short");
  if (plan.trace.features.taskType === "code") signals.add("code");
  if (plan.trace.features.taskType === "math" || plan.trace.features.taskType === "reasoning") signals.add("math");
  if (plan.trace.features.promptTokensEst > 2_000) signals.add("long");
  return [...signals];
}

function toOpenRouterModel(model: CatalogModel, catalog: CatalogIndex) {
  const endpoints = catalog.getEndpoints(model.id);
  const cheapest = catalog.cheapestEndpoint(model.id);
  const output = openRouterOutputModalities(model);
  const params = new Set<string>();
  for (const endpoint of endpoints) for (const parameter of endpoint.supportedParameters) params.add(parameter);
  return {
    id: model.id,
    canonical_slug: model.id,
    name: model.name,
    created: 0,
    description: null,
    context_length: model.contextLength,
    architecture: {
      modality: `${model.modalities.input.join("+")}->${output.join("+")}`,
      input_modalities: model.modalities.input,
      output_modalities: output,
    },
    pricing: {
      prompt: cheapest ? (cheapest.pricing.promptPico / 1_000_000_000_000).toString() : null,
      completion: cheapest ? (cheapest.pricing.completionPico / 1_000_000_000_000).toString() : null,
    },
    top_provider: {
      context_length: model.contextLength,
      max_completion_tokens: cheapest?.maxCompletionTokens ?? null,
      is_moderated: false,
    },
    supported_parameters: [...params].sort(),
  };
}
