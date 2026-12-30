import type { PreferenceIndex } from "../labels/labels";
import { supportsGeminiMedia } from "../adapters/gemini-media";
import { GatewayError } from "../core/errors";
import { picoPerTokenFromPerMTok } from "../core/money";
import { createRng, hashString } from "../core/rng";
import { blendedPico, type CatalogIndex } from "../catalog/index";
import type { CatalogEndpoint, CatalogModel, Modality, SizeClass } from "../catalog/schema";
import { classify, type ClassifierFeatures } from "./classify";
import { parseModelRef, type ParsedModelRef, type RoutingSort } from "./model-ref";
import { matchRule, type PolicyConfig, type SortStrategy } from "./policy";
import type { EndpointStat } from "./stats";
import type { ProfileIndex } from "../research/index";
import type { Category, ProfileEntry } from "../research/types";
import { candidateFromProfile, categoryFor } from "./learned/features";
import type { RouterRanker } from "./learned/ranker";
import type { ValueRouter } from "./value/rank";
import { gatewayModalities } from "./smart";
import { lowerBoundAffinity, paretoPrune, utilityScore, type UtilityPreset } from "./utility";
import {
  capabilityRejection,
  contextRejection,
  dataPolicyRejection,
  diversifyChain,
  lifecycleRejection,
  staleFactNames,
  type GateOptions,
} from "./gates";

/**
 * Pure routing stages. Each one takes plain data and returns plain data; only
 * `execute` in `executor.ts` performs effects. Keeping them separate is what
 * makes a golden trace and the "filter never returns a violating endpoint"
 * property testable without a network.
 */

export const TRACE_FILTER_LIMIT = 60;
export const TIER_MODEL_LIMIT = 12;

/** The only sorts a caller may request. `quality` is reachable via `:exacto`. */
export type ProviderSort = "price" | "throughput" | "latency";

export interface ProviderPreferences {
  order?: string[];
  only?: string[];
  ignore?: string[];
  allow_fallbacks?: boolean;
  require_parameters?: boolean;
  data_collection?: "allow" | "deny";
  zdr?: boolean;
  quantizations?: string[];
  max_price?: { prompt?: number; completion?: number };
  sort?: ProviderSort | { by: ProviderSort; partition?: "model" | "none" };
  /** Soft hint in tokens/sec; misses move to the end of the list, never out. */
  preferred_min_throughput?: number;
  /** Soft hint in seconds; measured TTFB above it is deprioritized, not rejected. */
  preferred_max_latency?: number;
}

export interface RouteRequest {
  model: string;
  models?: string[];
  provider?: ProviderPreferences;
  max_tokens?: number;
  messages?: { role: string; content: string }[];
  route?: "fallback";
  /** Planner inputs the gateway already knows from the parsed body. */
  hasTools?: boolean;
  /** The tools belong to a coding agent. When unknown, a coding task with tools counts as one. */
  agentWork?: boolean;
  hasJsonSchema?: boolean;
  hasImages?: boolean;
  inputModalities?: Modality[];
  /** True only for a request with validated inline media parts. */
  inlineGeminiMedia?: boolean;
  requestedParameters?: string[];
  /** `x-router-task` override for the deterministic classifier. */
  taskOverride?: ClassifierFeatures["taskType"];
}

export interface RouteContext {
  catalog: CatalogIndex;
  policy: PolicyConfig;
  /** Providers that can serve a request now: a key is set or a local runtime answered. */
  configuredProviders: ReadonlySet<string>;
  stats?: ReadonlyMap<string, EndpointStat>;
  health?: ReadonlyMap<string, number>;
  /** Capability profiles from the research knowledge base. */
  research?: ProfileIndex;
  /** The trained ranker that powers the `learned` strategy. */
  ranker?: RouterRanker;
  /** Predicts chance and cost per model; Smart ranks by it when loaded. */
  value?: ValueRouter;
  /** Local providers in the catalog whose runtime did not answer discovery. */
  localProvidersDown?: ReadonlySet<string>;
  /** Plan as if every provider had credentials. Planning only, never execution. */
  assumeAvailable?: boolean;
  /** Preview-only access to audited native modality declarations. */
  previewNative?: boolean;
  /** How many recommendations to list; 3 when absent. */
  recommendationLimit?: number;
  /** Compare top 3 picks by task (decision 0024). Part of the snapshot, so routing stays deterministic. */
  preferences?: PreferenceIndex;
  /** Hard-gate overrides (deprecated models, strict freshness). */
  gates?: GateOptions;
  seed: number;
  now: number;
}

export interface AvailabilityReport {
  /** Cloud providers with a configured key. */
  keyed: string[];
  /** Local providers whose runtime answered discovery. */
  localUp: string[];
  /** Local providers the catalog lists but nothing answered for. */
  localDown: string[];
}

/**
 * Three availability states, not two. A local provider is not available just
 * because the catalog mentions it: something has to answer. Reporting the
 * `localDown` set is what keeps "best available" honest with zero keys.
 */
export function availabilityReport(ctx: RouteContext): AvailabilityReport {
  const localIds = new Set(
    ctx.catalog.listProviders().filter((provider) => provider.kind === "local").map((provider) => provider.id),
  );
  // The report always describes reality. `assumeAvailable` is a planning
  // switch, so it must never make the trace claim keys that are not set.
  const configured = ctx.configuredProviders;
  const keyed: string[] = [];
  const localUp: string[] = [];
  for (const id of [...configured].sort()) {
    if (localIds.has(id)) localUp.push(id);
    else keyed.push(id);
  }
  const localDown = [...(ctx.localProvidersDown ?? [])].filter((id) => localIds.has(id)).sort();
  return { keyed, localUp, localDown };
}

export interface FilteredEndpoint {
  endpointId: string;
  modelId: string;
  providerId: string;
  reason: string;
}

export interface Candidate {
  modelId: string;
  endpoint: CatalogEndpoint;
}

export interface ParsedRequest {
  refs: ParsedModelRef[];
  primary: ParsedModelRef;
  features: ClassifierFeatures;
  provider: ProviderPreferences;
  /** Explicit sort from `provider.sort`, else from the id variant. */
  requestSort: SortStrategy | null;
  allowFallbacks: boolean;
  maxAttempts: number;
}

/** Stage 1: grammar, classifier features, and the request-level knobs. */
export function parseRequest(request: RouteRequest, policy: PolicyConfig): ParsedRequest {
  const refs = [request.model, ...(request.models ?? [])].map(parseModelRef);
  const primary = refs[0]!;
  if (request.route !== undefined && request.route !== "fallback") {
    // The only documented value today; anything else is a typo, not a feature.
    throw GatewayError.badRequest(`Unsupported route "${String(request.route)}". Use "fallback".`, "route");
  }

  const features = classify({
    messages: request.messages ?? [],
    ...(request.hasTools !== undefined ? { hasTools: request.hasTools } : {}),
    ...(request.hasJsonSchema !== undefined ? { hasJsonSchema: request.hasJsonSchema } : {}),
    ...(request.hasImages !== undefined ? { hasImages: request.hasImages } : {}),
    ...(request.taskOverride !== undefined ? { overrideTaskType: request.taskOverride } : {}),
  });

  const provider = request.provider ?? {};
  const explicit = typeof provider.sort === "string" ? provider.sort : provider.sort?.by;

  return {
    refs,
    primary,
    features,
    provider,
    requestSort: explicit ?? primary.sort ?? null,
    allowFallbacks: provider.allow_fallbacks ?? policy.defaults.allowFallbacks,
    maxAttempts: policy.defaults.maxAttempts,
  };
}

export interface Expansion {
  modelIds: string[];
  virtual: string | null;
  /** Sort a virtual model asks for, overridden by the request. */
  virtualSort?: SortStrategy;
  rulesApplied: string[];
  requirements: { modalities?: Modality[]; parameters?: string[] };
  notes: string[];
}

/**
 * Stage 2: virtual models, tiers, rules, and `models[]`. A virtual model is
 * looked up by catalog id first and then by base id, so `router/tiny:free`
 * still resolves its policy entry.
 */
export function expandModels(parsed: ParsedRequest, policy: PolicyConfig, catalog: CatalogIndex, configured: ReadonlySet<string>): Expansion {
  const notes: string[] = [];
  const primary = parsed.primary;
  const virtualName = policy.virtual[primary.catalogId]
    ? primary.catalogId
    : policy.virtual[primary.baseId]
      ? primary.baseId
      : null;

  let modelIds: string[] = [];
  let requirements: Expansion["requirements"] = {};
  let rulesApplied: string[] = [];
  let virtualSort: SortStrategy | undefined;

  if (virtualName) {
    const virtual = policy.virtual[virtualName]!;
    virtualSort = virtual.sort;
    const candidateRules = (virtual.rules ?? [])
      .map((name) => policy.rules.find((rule) => rule.name === name))
      .filter((rule): rule is NonNullable<typeof rule> => Boolean(rule));
    const matched = matchRule(candidateRules, parsed.features);
    if (matched) {
      rulesApplied = [matched.name];
      requirements = matched.use.require ?? {};
      notes.push(`Rule "${matched.name}" selected ${matched.use.chain.join(" -> ")}.`);
      modelIds = expandChain(matched.use.chain, policy, catalog, configured, notes);
    } else if (virtual.select) {
      modelIds = selectModels(virtual.select, catalog, configured);
    } else {
      modelIds = expandChain(virtual.chain ?? virtual.fallbackChain ?? [], policy, catalog, configured, notes);
    }
  } else {
    const canonical = catalog.resolveId(primary.catalogId);
    if (!canonical) {
      throw GatewayError.notFound(`Model "${primary.catalogId}" is not in the catalog.`);
    }
    modelIds = [canonical];
  }

  // Ordered fallbacks: `models[]` is appended after the primary chain.
  for (const ref of parsed.refs.slice(1)) {
    const virtual = policy.virtual[ref.catalogId] ?? policy.virtual[ref.baseId];
    if (virtual) {
      const chain = virtual.chain ?? virtual.fallbackChain ?? [];
      modelIds.push(...expandChain(chain, policy, catalog, configured, notes));
      continue;
    }
    const canonical = catalog.resolveId(ref.catalogId);
    if (canonical) modelIds.push(canonical);
    else notes.push(`Fallback model "${ref.catalogId}" is not in the catalog.`);
  }

  if (!virtualName && modelIds.length === 0) {
    throw GatewayError.notFound(`Model "${primary.catalogId}" is not in the catalog.`);
  }

  return {
    modelIds: unique(modelIds),
    virtual: virtualName,
    ...(virtualSort ? { virtualSort } : {}),
    rulesApplied,
    requirements,
    notes,
  };
}

/** Resolve tier names, virtual chains and explicit ids into canonical models. */
export function expandChain(
  chain: readonly string[],
  policy: PolicyConfig,
  catalog: CatalogIndex,
  configured: ReadonlySet<string>,
  notes: string[],
): string[] {
  const out: string[] = [];
  for (const item of chain) {
    const tier = policy.tiers[item];
    if (tier) {
      if (tier.models?.length) {
        for (const id of tier.models) {
          const canonical = catalog.resolveId(id);
          if (canonical) out.push(canonical);
          else notes.push(`Tier "${item}" references unknown model "${id}".`);
        }
      } else if (tier.select) {
        out.push(...selectModels(tier.select, catalog, configured));
      }
      continue;
    }
    const canonical = catalog.resolveId(item);
    if (canonical) out.push(canonical);
    else notes.push(`Chain entry "${item}" is neither a tier nor a catalog model.`);
  }
  return unique(out);
}

export function selectModels(
  selector: {
    sizeClass?: SizeClass[];
    minContext?: number;
    requires?: string[];
    /** Consider the whole catalog; used by evidence-driven virtual models. */
    all?: boolean;
    limit?: number;
  },
  catalog: CatalogIndex,
  configured: ReadonlySet<string>,
): string[] {
  const reachable = (model: CatalogModel) =>
    catalog
      .getEndpoints(model.id)
      .some((endpoint) => endpoint.status === "active" && configured.has(endpoint.providerId));

  if (selector.all) {
    // `all` means all: the ranker needs every reachable model. An alphabetical
    // slice here silently excluded hundreds of models by id order.
    const models = catalog.listModels().filter(reachable).sort((a, b) => a.id.localeCompare(b.id));
    return (selector.limit ? models.slice(0, selector.limit) : models).map((model) => model.id);
  }

  const limit = selector.limit ?? TIER_MODEL_LIMIT;
  const classes = selector.sizeClass ?? [];
  return catalog
    .selectModels({
      ...(classes.length ? { sizeClass: classes } : {}),
      ...(selector.minContext ? { minContext: selector.minContext } : {}),
      ...(selector.requires ? { requires: selector.requires } : {}),
    })
    // A tier must be reachable with the current keys before it consumes one of
    // the limited slots. Otherwise inactive or unconfigured models fill the
    // tier and are filtered out later, leaving fewer attempts than intended.
    .filter(reachable)
    .slice(0, limit)
    .map((model) => model.id);
}

/** Stage 3: catalog ids to models with their provider endpoints. */
export function resolveModels(
  ids: readonly string[],
  catalog: CatalogIndex,
): { models: CatalogModel[]; missing: string[] } {
  const models: CatalogModel[] = [];
  const missing: string[] = [];
  for (const id of ids) {
    const model = catalog.getModel(id);
    if (model) {
      if (!models.some((entry) => entry.id === model.id)) models.push(model);
    } else {
      missing.push(id);
    }
  }
  return { models, missing };
}

export interface FilterInput {
  request: RouteRequest;
  features: ClassifierFeatures;
  provider: ProviderPreferences;
  requirements: Expansion["requirements"];
  configuredProviders: ReadonlySet<string>;
  health?: ReadonlyMap<string, number>;
  research?: ProfileIndex;
  gates?: GateOptions;
  smart?: boolean;
  previewNative?: boolean;
  now: number;
}

/**
 * Stage 4: drop every endpoint that violates a hard constraint. `preferred_*`
 * hints are soft, so they are never checked here.
 */
export function filterEndpoints(
  models: readonly CatalogModel[],
  input: FilterInput,
  catalog: CatalogIndex,
): { kept: Candidate[]; rejected: FilteredEndpoint[]; rejectedCount: number; staleCount: number } {
  const kept: Candidate[] = [];
  const rejected: FilteredEndpoint[] = [];
  let rejectedCount = 0;
  let staleCount = 0;

  for (const model of models) {
    const research = input.research?.get(model.id) ?? null;
    for (const endpoint of catalog.getEndpoints(model.id)) {
      const reason = rejectionReason(endpoint, model, input, catalog);
      if (!reason) {
        if (staleFlagsFor(endpoint, research, input.now, input.gates?.maxFactAgeDays).length > 0) staleCount++;
        kept.push({ modelId: model.id, endpoint });
        continue;
      }
      rejectedCount++;
      if (rejected.length < TRACE_FILTER_LIMIT) {
        rejected.push({ endpointId: endpoint.id, modelId: model.id, providerId: endpoint.providerId, reason });
      }
    }
  }

  return { kept, rejected, rejectedCount, staleCount };
}

/** Facts older than the freshness limit, by name. Never a rejection by itself. */
export function staleFlagsFor(
  endpoint: CatalogEndpoint,
  research: ProfileEntry | null,
  now: number,
  maxAgeDays?: number,
): string[] {
  return staleFactNames(
    [
      { name: "endpoint_source", retrievedAt: endpoint.source.fetchedAt },
      ...(research?.updatedAt ? [{ name: "research_profile", retrievedAt: research.updatedAt }] : []),
    ],
    now,
    maxAgeDays,
  );
}

export function rejectionReason(
  endpoint: CatalogEndpoint,
  model: CatalogModel,
  input: FilterInput,
  catalog: CatalogIndex,
): string | null {
  const { request, provider, requirements, features, gates } = input;
  if (endpoint.status !== "active") return `status_${endpoint.status}`;
  if (provider.only && !provider.only.includes(endpoint.providerId)) return "provider_not_in_only";
  if (provider.ignore?.includes(endpoint.providerId)) return "provider_ignored";

  const providerInfo = catalog.getProvider(endpoint.providerId);
  if (!input.configuredProviders.has(endpoint.providerId)) return "provider_not_configured";

  const openUntil = input.health?.get(endpoint.id);
  if (openUntil !== undefined && openUntil > input.now) return "circuit_open";

  const research = input.research?.get(model.id) ?? null;

  const importedStatus = model.research?.facts.status;
  const lifecycle = lifecycleRejection(
    importedStatus === "active" || importedStatus === "retired" || importedStatus === "deprecated"
      ? importedStatus : research?.lifecycleStatus, gates ?? {},
  );
  if (lifecycle) return lifecycle;

  const policy = dataPolicyRejection({
    zdr: provider.zdr === true,
    denyCollection: provider.data_collection === "deny",
    provider: providerInfo,
    research,
  });
  if (policy) return policy;

  if (provider.quantizations && !provider.quantizations.includes(endpoint.quantization ?? "unknown")) {
    return "quantization_not_allowed";
  }

  // Capabilities the router itself relies on are always required: dropping
  // `tools` or `response_format` silently would change the response contract.
  // Everything else is only enforced under `require_parameters`, because
  // provider parameter lists are advisory and often omit common fields such as
  // `max_tokens` that the endpoint still accepts.
  const required = new Set<string>(requirements.parameters ?? []);
  if (request.hasTools) required.add("tools");
  if (request.hasJsonSchema) required.add("response_format");
  const capability = capabilityRejection({
    model,
    endpoint,
    requirements: { ...requirements, parameters: [...required] },
    ...(request.hasImages !== undefined ? { hasImages: request.hasImages } : {}),
    ...(request.hasJsonSchema !== undefined ? { hasJsonSchema: request.hasJsonSchema } : {}),
  });
  if (capability && capability !== "missing_parameter_image") return capability;
  if (input.smart && !model.modalities.output.includes("text")) return "no_text_output";
  const requiredInputs = request.inputModalities ?? [];
  if (requiredInputs.length) {
    const modelInput = model.modalities.input;
    const gatewayInput = gatewayModalities({ modelId: model.id, endpoint }, catalog);
    const auditedNative = (input.previewNative || request.inlineGeminiMedia) && supportsGeminiMedia(endpoint.providerId, endpoint.upstreamModelId);
    for (const modality of requiredInputs) {
      if (!modelInput.includes(modality) || (!gatewayInput.includes(modality) && !auditedNative)) return "unsupported_input_" + modality;
    }
    if (request.inlineGeminiMedia && auditedNative && (request.hasTools ||
        request.requestedParameters?.some((parameter) => !["temperature", "top_p"].includes(parameter)))) {
      return "unsupported_gemini_media_parameter";
    }
  }
  if (input.smart && endpoint.providerId === "openai" && /^gpt-6\.2-(astra|sol)$/.test(endpoint.upstreamModelId)) {
    const unsupported = request.requestedParameters?.find((parameter) => ["temperature", "top_p", "logprobs", "top_logprobs"].includes(parameter));
    if (unsupported) return "missing_parameter_" + unsupported;
  }
  if (request.max_tokens && endpoint.maxCompletionTokens && request.max_tokens > endpoint.maxCompletionTokens) return "output_limit_exceeded";
  if (provider.require_parameters) {
    for (const parameter of forwardedParameters(request)) required.add(parameter);
    required.add("tools");
    required.add("response_format");
    for (const parameter of required) {
      if (!endpoint.supportedParameters.includes(parameter)) return `missing_parameter_${parameter}`;
    }
  }

  const context = contextRejection(endpoint.contextLength, features.promptTokensEst, request.max_tokens ?? 0);
  if (context) return context;

  if (provider.max_price?.prompt !== undefined) {
    if (endpoint.pricing.promptPico > picoPerTokenFromPerMTok(provider.max_price.prompt)) return "above_max_price";
  }
  if (provider.max_price?.completion !== undefined) {
    if (endpoint.pricing.completionPico > picoPerTokenFromPerMTok(provider.max_price.completion)) return "above_max_price";
  }

  if (gates?.strictFreshness && staleFlagsFor(endpoint, research, input.now, gates.maxFactAgeDays).length > 0) {
    return "stale_fact";
  }
  return null;
}

/** Parameters this request actually sends upstream. */
export function forwardedParameters(request: RouteRequest): string[] {
  const parameters: string[] = [...(request.requestedParameters ?? [])];
  if (request.hasTools) parameters.push("tools");
  if (request.hasJsonSchema) parameters.push("response_format");
  if (request.max_tokens !== undefined) parameters.push("max_tokens");
  return parameters;
}

export interface OrderInput {
  provider: ProviderPreferences;
  sort: SortStrategy;
  stats?: ReadonlyMap<string, EndpointStat>;
  seed: number;
  now: number;
  features?: ClassifierFeatures;
  research?: ProfileIndex;
  ranker?: RouterRanker;
  ranking?: ModelRanking[];
  /** Utility preset for the learned path; `balanced` is the default. */
  preset?: UtilityPreset;
}

/** One row of the learned ranking, kept for the decision trace. */
export interface ModelRanking {
  modelId: string;
  score: number;
  affinity: number;
  /** 0 = D, 1 = C, 2 = B, 3 = A. */
  evidence: 0 | 1 | 2 | 3;
  pricePerMTok: number;
}

/**
 * Stage 5: ordering. `order` and `sort` are explicitly requested, so they are
 * deterministic and never load-balance. Only the default strategy spreads load,
 * and it does so with a seeded RNG so a replay is identical.
 *
 * `learned` ranks whole models with the trained ranker, then keeps endpoints of
 * the best model first. Hard constraints have already been applied, so the
 * ranker can only reorder survivors; it can never rescue an ineligible one.
 */
export function orderCandidates(kept: readonly Candidate[], input: OrderInput): Candidate[] {
  if (kept.length <= 1) return [...kept];

  if (input.sort === "learned" && input.ranker && input.features) {
    return orderLearned(kept, input);
  }

  const partition = typeof input.provider.sort === "object" ? input.provider.sort.partition : undefined;
  const acrossModels = partition === "none";

  if (acrossModels) return orderGroup([...kept], input, "all");

  const groups = new Map<string, Candidate[]>();
  const order: string[] = [];
  for (const candidate of kept) {
    const bucket = groups.get(candidate.modelId);
    if (bucket) bucket.push(candidate);
    else {
      groups.set(candidate.modelId, [candidate]);
      order.push(candidate.modelId);
    }
  }
  return order.flatMap((modelId) => orderGroup(groups.get(modelId) ?? [], input, modelId));
}

/** The category a request is really about, for ranking and for the trace. */
export function categoryForRequest(features: ClassifierFeatures): Category {
  return categoryFor(features);
}

/**
 * Score every model once with the trained ranker. Pure: the same candidates,
 * features and artifact always produce the same ordering, and ties break on
 * price and then id so two endpoints never swap on a hash iteration order.
 */
export function rankModels(
  kept: readonly Candidate[],
  input: { features: ClassifierFeatures; research?: ProfileIndex; ranker: RouterRanker },
): ModelRanking[] {
  const category = categoryFor(input.features);
  const needs = { promptTokens: input.features.promptTokensEst };
  const byModel = new Map<string, Candidate[]>();

  for (const candidate of kept) {
    const bucket = byModel.get(candidate.modelId);
    if (bucket) bucket.push(candidate);
    else byModel.set(candidate.modelId, [candidate]);
  }

  const rankings: ModelRanking[] = [];
  for (const [modelId, group] of byModel) {
    const cheapest = group.reduce((best, entry) =>
      blendedPico(entry.endpoint) < blendedPico(best.endpoint) ? entry : best,
    );
    const profile = input.research?.get(modelId) ?? null;
    // Evidence floor: a model with no profile, no category entry, or only
    // D-level evidence is masked from the prior ranking. It is not scored as a
    // mediocre model, and it keeps its place in the static fallback ordering.
    const scored = profile?.categories[category];
    if (!profile || !scored || scored[1] === 0) continue;
    // Cost is what this route would actually pay at its cheapest surviving
    // endpoint, not the research profile's list price: presets and Pareto
    // pruning must see real provider differences.
    const endpointPricePerMTok = blendedPico(cheapest.endpoint) / 1_000_000;
    const candidate = candidateFromProfile(profile, category, {
      pricePerMTok: endpointPricePerMTok,
      contextLength: cheapest.endpoint.contextLength,
      hasTools: cheapest.endpoint.supportedParameters.includes("tools"),
    });
    rankings.push({
      modelId,
      score: input.ranker.score(category, candidate, needs),
      affinity: Number(candidate.affinity.toFixed(3)),
      evidence: candidate.evidenceCode,
      pricePerMTok: Number(endpointPricePerMTok.toFixed(3)),
    });
  }

  return rankings.sort(
    (a, b) =>
      b.score - a.score ||
      a.pricePerMTok - b.pricePerMTok ||
      a.modelId.localeCompare(b.modelId),
  );
}

function orderLearned(kept: readonly Candidate[], input: OrderInput): Candidate[] {
  const ranking = input.ranking ?? rankModels(kept, {
    features: input.features!,
    ...(input.research ? { research: input.research } : {}),
    ranker: input.ranker!,
  });
  const preset = input.preset ?? "balanced";

  // The query block is identical for every candidate in one request, so the
  // ordering is decided by the candidate features. Re-score them with the
  // selected preset over an evidence-discounted affinity, then drop models that
  // another model beats on both utility and price.
  const rows = ranking.map((entry) => ({
    modelId: entry.modelId,
    cost: entry.pricePerMTok,
    utility: utilityScore({
      preset,
      affinity: lowerBoundAffinity(entry.affinity, entry.evidence) ?? 0,
      pricePerMTok: entry.pricePerMTok,
    }),
  }));
  const frontier = new Set(paretoPrune(rows).map((row) => row.modelId));
  const ranked = new Set(rows.map((row) => row.modelId));
  const rank = new Map(
    [...rows]
      .sort((a, b) => b.utility - a.utility || a.cost - b.cost || a.modelId.localeCompare(b.modelId))
      .map((row, index) => [row.modelId, index]),
  );

  const groups = new Map<string, Candidate[]>();
  for (const candidate of kept) {
    const bucket = groups.get(candidate.modelId);
    if (bucket) bucket.push(candidate);
    else groups.set(candidate.modelId, [candidate]);
  }

  return [...groups.entries()]
    // A masked model (not in the ranking at all) keeps its fallback place. A
    // ranked model off the Pareto frontier is dominated and is not attempted.
    .filter(([modelId]) => !ranked.has(modelId) || frontier.has(modelId))
    .sort(
      ([modelA], [modelB]) =>
        (rank.get(modelA) ?? Number.MAX_SAFE_INTEGER) - (rank.get(modelB) ?? Number.MAX_SAFE_INTEGER) ||
        modelA.localeCompare(modelB),
    )
    .flatMap(([, group]) =>
      [...group].sort(
        (a, b) => blendedPico(a.endpoint) - blendedPico(b.endpoint) || a.endpoint.id.localeCompare(b.endpoint.id),
      ),
    );
}

function orderGroup(group: Candidate[], input: OrderInput, seedKey: string): Candidate[] {
  if (group.length <= 1) return group;

  // An explicit provider order is the caller's strongest instruction, so the
  // soft performance hints do not get to reshuffle it.
  if (input.provider.order?.length) {
    const rank = new Map(input.provider.order.map((id, index) => [id, index]));
    return [...group].sort((a, b) => {
      const ra = rank.get(a.endpoint.providerId) ?? Number.MAX_SAFE_INTEGER;
      const rb = rank.get(b.endpoint.providerId) ?? Number.MAX_SAFE_INTEGER;
      return ra - rb || blendedPico(a.endpoint) - blendedPico(b.endpoint);
    });
  }

  let ordered: Candidate[];

  if (input.sort === "price") {
    ordered = [...group].sort((a, b) => blendedPico(a.endpoint) - blendedPico(b.endpoint) || a.endpoint.id.localeCompare(b.endpoint.id));
  } else if (input.sort === "latency" || input.sort === "throughput") {
    const stats = input.stats ?? new Map<string, EndpointStat>();
    const value = (candidate: Candidate) => {
      const stat = stats.get(candidate.endpoint.id);
      return input.sort === "latency" ? stat?.ttfbMsEwma : stat?.tokensPerSecEwma;
    };
    // Unmeasured endpoints keep their original order at the end; no data is
    // never evidence of being fast.
    const measured = group.filter((candidate) => typeof value(candidate) === "number");
    const missing = group.filter((candidate) => typeof value(candidate) !== "number");
    measured.sort((a, b) => {
      const va = value(a) as number;
      const vb = value(b) as number;
      return (input.sort === "latency" ? va - vb : vb - va) || blendedPico(a.endpoint) - blendedPico(b.endpoint);
    });
    ordered = [...measured, ...missing];
  } else if (input.sort === "quality") {
    const stats = input.stats ?? new Map<string, EndpointStat>();
    ordered = [...group].sort((a, b) => {
      const ea = stats.get(a.endpoint.id)?.errorRateEwma;
      const eb = stats.get(b.endpoint.id)?.errorRateEwma;
      // Unmeasured endpoints rank last: no data is not evidence of quality.
      const ra = typeof ea === "number" ? ea : Number.POSITIVE_INFINITY;
      const rb = typeof eb === "number" ? eb : Number.POSITIVE_INFINITY;
      return ra - rb || blendedPico(a.endpoint) - blendedPico(b.endpoint) || a.endpoint.id.localeCompare(b.endpoint.id);
    });
  } else {
    ordered = weightedSample(group, input.stats ?? new Map(), (input.seed ^ Number.parseInt(hashString(seedKey), 16)) >>> 0);
  }

  // Soft thresholds reorder after the chosen strategy: a preferred endpoint
  // wins a tie, but a miss is only moved to the end, never filtered out.
  return preferByPerformance(ordered, input);
}

function preferByPerformance(ordered: Candidate[], input: OrderInput): Candidate[] {
  const minThroughput = input.provider.preferred_min_throughput;
  const maxLatency = input.provider.preferred_max_latency;
  if (minThroughput === undefined && maxLatency === undefined) return ordered;

  const stats = input.stats ?? new Map<string, EndpointStat>();
  const preferred: Candidate[] = [];
  const rest: Candidate[] = [];
  for (const candidate of ordered) {
    const stat = stats.get(candidate.endpoint.id);
    // A missing measurement cannot prove the endpoint meets the threshold, so
    // it is deprioritized with the misses. Cold starts are unaffected because
    // they are all in the same bucket and keep their order.
    const throughputOk =
      minThroughput === undefined ||
      (typeof stat?.tokensPerSecEwma === "number" && stat.tokensPerSecEwma >= minThroughput);
    const latencyOk =
      maxLatency === undefined ||
      (typeof stat?.ttfbMsEwma === "number" && stat.ttfbMsEwma <= maxLatency * 1_000);
    (throughputOk && latencyOk ? preferred : rest).push(candidate);
  }
  return [...preferred, ...rest];
}

/**
 * Default strategy: price-weighted sampling without replacement. Weight is a
 * softmax over blended price (temperature = the mean candidate price) times
 * measured reliability, which keeps a healthy endpoint from being starved while
 * still preferring cheaper ones.
 *
 * This is our documented approximation of OpenRouter's competitive-edge
 * balancing; it is seeded, so it is reproducible.
 */
export function weightedSample(
  group: readonly Candidate[],
  stats: ReadonlyMap<string, EndpointStat>,
  seed: number,
): Candidate[] {
  const rng = createRng(seed);
  const prices = group.map((candidate) => blendedPico(candidate.endpoint));
  const cheapest = Math.min(...prices);
  const mean = prices.reduce((sum, price) => sum + price, 0) / Math.max(1, prices.length);
  const temperature = Math.max(1, mean);
  const weights = group.map((candidate, index) => {
    const errorRate = stats.get(candidate.endpoint.id)?.errorRateEwma ?? 0;
    const reliability = Math.max(0.05, 1 - Math.min(1, errorRate));
    return Math.exp(-(prices[index]! - cheapest) / temperature) * reliability;
  });

  const remaining = group.map((_, index) => index);
  const out: Candidate[] = [];
  while (remaining.length > 0) {
    const total = remaining.reduce((sum, index) => sum + weights[index]!, 0);
    let threshold = rng.next() * total;
    let chosen = remaining[remaining.length - 1]!;
    for (const index of remaining) {
      threshold -= weights[index]!;
      if (threshold <= 0) {
        chosen = index;
        break;
      }
    }
    out.push(group[chosen]!);
    remaining.splice(remaining.indexOf(chosen), 1);
  }
  return out;
}

/** Stage 6: ordered candidates to deduped, capped attempts. */
export function chainAttempts(
  ordered: readonly Candidate[],
  input: {
    allowFallbacks: boolean;
    maxAttempts: number;
    familyOf?: (modelId: string) => string | null;
    maxPerProvider?: number;
  },
): Candidate[] {
  // Diversity runs before the chain cap so a second attempt from another
  // family survives; the primary is never moved.
  const diversified = diversifyChain(ordered, {
    familyOf: input.familyOf ?? (() => null),
    ...(input.maxPerProvider !== undefined ? { maxPerProvider: input.maxPerProvider } : {}),
  });

  const out: Candidate[] = [];
  const seen = new Set<string>();
  const primaryModel = diversified[0]?.modelId;

  for (const candidate of diversified) {
    if (!input.allowFallbacks && candidate.modelId !== primaryModel) continue;
    if (seen.has(candidate.endpoint.id)) continue;
    seen.add(candidate.endpoint.id);
    out.push(candidate);
    if (out.length >= input.maxAttempts) break;
  }
  return out;
}

export function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

export type { RoutingSort };
