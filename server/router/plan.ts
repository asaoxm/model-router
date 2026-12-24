import { GatewayError } from "../core/errors";
import { supportsGeminiMedia } from "../adapters/gemini-media";
import type { CatalogEndpoint } from "../catalog/schema";
import type { ClassifierFeatures } from "./classify";
import type { SortStrategy } from "./policy";
import {
  availabilityReport,
  chainAttempts,
  expandModels,
  filterEndpoints,
  orderCandidates,
  parseRequest,
  rankModels,
  resolveModels,
  type AvailabilityReport,
  type FilteredEndpoint,
  type ModelRanking,
  type RouteContext,
  type RouteRequest,
} from "./stages";
import type { Category } from "../research/types";
import { categoryForRequest } from "./stages";
import { DEFAULT_MAX_FACT_AGE_DAYS } from "./gates";
import type { UtilityPreset } from "./utility";
import { assessRequest, type RequestAssessment } from "./assess";
import { rankSmartCandidates, type SmartRecommendation } from "./smart";

/**
 * The routing decision: pure, synchronous, and deterministic given
 * (request, catalog, policy, seed). `execute` lives in `executor.ts`, so a
 * learned router can replace this file behind the same interface later.
 */

export interface RouteAttempt {
  endpointId: string;
  modelId: string;
  providerId: string;
  upstreamModelId: string;
  pricing: CatalogEndpoint["pricing"];
  contextLength: number;
  supportedParameters: string[];
  nativeGeminiMedia?: true;
  /** Why this attempt is here, relative to the previous one. */
  reason: string | null;
}

export interface DecisionTrace {
  requested: string;
  canonicalModels: string[];
  virtual: string | null;
  sort: SortStrategy;
  /** Capability category the ranker used, when learned ordering ran. */
  category: Category | null;
  /** Utility preset applied by the learned path; null for static ordering. */
  utility: UtilityPreset | null;
  /** Top of the learned model ranking; omitted for static strategies. */
  ranking: ModelRanking[];
  features: ClassifierFeatures;
  rulesApplied: string[];
  filtered: FilteredEndpoint[];
  filteredCount: number;
  attemptsConsidered: number;
  /** Candidates that passed every filter but were cut by maxAttempts. */
  attemptsDropped: number;
  /** Staleness flags that did not exclude a candidate (unless strictFreshness). */
  gateFlags: string[];
  /** Kept candidates whose facts are older than the freshness limit. */
  staleCandidates: number;
  seed: number;
  notes: string[];
  assessment?: RequestAssessment;
  recommendations?: SmartRecommendation[];
}

export interface RoutingPlan {
  attempts: RouteAttempt[];
  trace: DecisionTrace;
}

/** The stable seam: a learned router implements the same method. */
export interface Router {
  plan(request: RouteRequest, ctx: RouteContext): RoutingPlan;
}

export function planRoute(request: RouteRequest, ctx: RouteContext): RoutingPlan {
  const parsed = parseRequest(request, ctx.policy);

  // `assumeAvailable` is a planning-only switch for "what would we pick if
  // every provider had credentials?". It never reaches execution: the plan is
  // data, and the executor still needs a real key for the provider it names.
  const configured = ctx.assumeAvailable
    ? new Set(ctx.catalog.listProviders().map((provider) => provider.id))
    : ctx.configuredProviders;

  const expansion = expandModels(parsed, ctx.policy, ctx.catalog, configured);

  const { models, missing } = resolveModels(expansion.modelIds, ctx.catalog);
  const notes = [...expansion.notes];
  for (const id of missing) notes.push(`Model "${id}" resolved to no catalog entry.`);

  if (models.length === 0) {
    throw GatewayError.notFound(
      `No routable endpoint for "${request.model}" with the current constraints. Check that a provider key is configured.`,
    );
  }

  let sort: SortStrategy = parsed.requestSort ?? expansion.virtualSort ?? ctx.policy.defaults.sort;
  const smart = sort === "smart" || expansion.virtual === "router/smart";
  const assessment = smart ? assessRequest(request.messages ?? [], parsed.features, {
    ...(request.inputModalities ? { modalities: request.inputModalities } : {}),
    ...(request.max_tokens ? { maxTokens: request.max_tokens } : {}),
    ...(request.taskOverride ? { override: request.taskOverride } : {}),
  }) : undefined;
  const effectiveRequest = assessment?.structuredOutput && !request.hasJsonSchema
    ? { ...request, hasJsonSchema: true } : request;

  // The trained ranker is opt-in by strategy: `auto` uses it whenever both
  // artifacts are loaded, `static` never does, and an explicit request sort
  // (or `:floor` / `:nitro` / `:exacto`) always wins over both.
  if (sort === "default" && ctx.policy.defaults.strategy !== "static") {
    if (ctx.ranker && ctx.research) {
      sort = "learned";
      notes.push("Learned ordering: ranked by the trained model over the research knowledge base.");
    } else if (ctx.policy.defaults.strategy === "learned") {
      notes.push("Learned ordering requested but no ranker/research artifact is loaded; using the static default.");
    }
  }
  if (sort === "learned" && (!ctx.ranker || !ctx.research)) {
    notes.push("Learned ordering requested but no ranker/research artifact is loaded; using the static default.");
    sort = "default";
  }

  const filtered = filterEndpoints(
    models,
    {
      request: effectiveRequest,
      features: parsed.features,
      provider: parsed.provider,
      requirements: expansion.requirements,
      configuredProviders: configured,
      ...(ctx.health ? { health: ctx.health } : {}),
      ...(ctx.research ? { research: ctx.research } : {}),
      ...(ctx.gates ? { gates: ctx.gates } : {}),
      smart,
      ...(ctx.previewNative !== undefined ? { previewNative: ctx.previewNative } : {}),
      now: ctx.now,
    },
    ctx.catalog,
  );

  if (filtered.staleCount > 0) {
    const limit = ctx.gates?.maxFactAgeDays ?? DEFAULT_MAX_FACT_AGE_DAYS;
    notes.push(
      `${filtered.staleCount} candidate(s) have facts older than ${limit} days; ${
        ctx.gates?.strictFreshness ? "excluded by strictFreshness" : "flagged, not excluded"
      }.`,
    );
  }

  let ranking: ModelRanking[] | null = null;
  if (sort === "learned" && ctx.ranker) {
    ranking = rankModels(filtered.kept, {
      features: parsed.features,
      ...(ctx.research ? { research: ctx.research } : {}),
      ranker: ctx.ranker,
    });
    if (ranking.length === 0) {
      // Evidence floor: nothing to rank means we must not invent a prior score.
      notes.push("No candidate has A/B/C evidence for this category; using the static default ordering.");
      sort = "default";
      ranking = null;
    }
  }

  const smartRanking = sort === "smart" && assessment
    ? rankSmartCandidates(filtered.kept, ctx, assessment, parsed.features.promptTokensEst, parsed.provider.order, request.inlineGeminiMedia, {
        text: [...(request.messages ?? [])].reverse().find((message) => message.role === "user")?.content ?? "",
        ...(request.max_tokens ? { maxTokens: request.max_tokens } : {}),
        agentWork: request.agentWork ?? (parsed.features.hasTools && assessment.evidenceCategory === "code"),
      })
    : undefined;
  const ordered = smartRanking?.ordered ?? orderCandidates(filtered.kept, {
    provider: parsed.provider,
    sort,
    ...(ctx.stats ? { stats: ctx.stats } : {}),
    ...(ctx.research ? { research: ctx.research } : {}),
    ...(ctx.ranker ? { ranker: ctx.ranker } : {}),
    features: parsed.features,
    ...(ranking ? { ranking } : {}),
    preset: ctx.policy.defaults.utility,
    seed: ctx.seed,
    now: ctx.now,
  });

  if (!parsed.allowFallbacks) notes.push("Fallbacks disabled; only the first model is attempted.");

  const chained = chainAttempts(ordered, {
    allowFallbacks: parsed.allowFallbacks,
    maxAttempts: parsed.maxAttempts,
    familyOf: (modelId) => ctx.catalog.getModel(modelId)?.family ?? null,
  });

  if (chained.length === 0) {
    throw GatewayError.notFound(
      `No routable endpoint for "${request.model}" with the current constraints. Check that a provider key is configured.`,
    );
  }

  const attempts = chained.map((candidate, index) => {
    const endpoint = candidate.endpoint;
    return {
      endpointId: endpoint.id,
      modelId: candidate.modelId,
      providerId: endpoint.providerId,
      upstreamModelId: endpoint.upstreamModelId,
      pricing: endpoint.pricing,
      contextLength: endpoint.contextLength,
      supportedParameters: endpoint.supportedParameters,
      ...(request.inlineGeminiMedia && supportsGeminiMedia(endpoint.providerId, endpoint.upstreamModelId)
        ? { nativeGeminiMedia: true as const } : {}),
      reason: index === 0 ? null : attemptReason(candidate.modelId, chained[index - 1]!.modelId),
    };
  });

  return {
    attempts,
    trace: {
      requested: request.model,
      canonicalModels: models.map((model) => model.id),
      virtual: expansion.virtual,
      sort,
      category: sort === "learned" ? categoryForRequest(parsed.features) : null,
      utility: sort === "learned" ? ctx.policy.defaults.utility : null,
      ranking: ranking ? ranking.slice(0, 12) : [],
      features: parsed.features,
      rulesApplied: expansion.rulesApplied,
      filtered: filtered.rejected,
      filteredCount: filtered.rejectedCount,
      attemptsConsidered: ordered.length,
      attemptsDropped: Math.max(0, ordered.length - attempts.length),
      gateFlags: filtered.staleCount > 0 ? ["stale_fact"] : [],
      staleCandidates: filtered.staleCount,
      seed: ctx.seed,
      notes,
      ...(assessment ? { assessment } : {}),
      ...(smartRanking ? { recommendations: smartRanking.recommendations } : {}),
    },
  };
}

function attemptReason(modelId: string, previousModelId: string): string {
  return modelId === previousModelId ? "endpoint_fallback" : "model_fallback";
}

export const staticRouter: Router = { plan: planRoute };

/** One side of the available-vs-overall comparison. */
export interface PlanOption {
  plan: RoutingPlan | null;
  error: { code: string; message: string } | null;
  /** Credentials the pick would need, empty when the caller already has them. */
  needs: string[];
}

export interface RouteComparison {
  available: PlanOption;
  overall: PlanOption;
  /** True when both plans would hit the same endpoint first. */
  sameSelection: boolean;
  availability: AvailabilityReport;
}

/**
 * Zero-key planning: rank over the whole catalog (overall), then over what the
 * caller can actually reach (available), and report both. Neither plan calls a
 * provider. `needs` is empty for a pick the caller can already make.
 */
export function planComparison(request: RouteRequest, ctx: RouteContext): RouteComparison {
  const available = attemptPlan(request, ctx, ctx);
  const overall = attemptPlan(request, { ...ctx, assumeAvailable: true }, { ...ctx, assumeAvailable: false });
  const sameSelection = Boolean(
    available.plan &&
      overall.plan &&
      available.plan.attempts[0]?.endpointId === overall.plan.attempts[0]?.endpointId,
  );
  return { available, overall, sameSelection, availability: availabilityReport(ctx) };
}

function attemptPlan(request: RouteRequest, planCtx: RouteContext, needsCtx: RouteContext): PlanOption {
  try {
    const plan = planRoute(request, planCtx);
    return { plan, error: null, needs: needsForPlan(plan, needsCtx) };
  } catch (error) {
    if (error instanceof GatewayError) {
      return { plan: null, error: { code: error.code, message: error.message }, needs: [] };
    }
    throw error;
  }
}

/** Human-readable names for what a plan's first attempt is missing. */
export function needsForPlan(plan: RoutingPlan, ctx: RouteContext): string[] {
  const attempt = plan.attempts[0];
  if (!attempt) return [];
  if (ctx.assumeAvailable || ctx.configuredProviders.has(attempt.providerId)) return [];
  const provider = ctx.catalog.getProvider(attempt.providerId);
  if (provider?.kind === "local") return [`local runtime "${provider.id}" not detected`];
  if (provider?.auth.envVar) return [provider.auth.envVar];
  return [`provider "${attempt.providerId}" not configured`];
}
