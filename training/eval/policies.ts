import { CatalogIndex, blendedPico } from "../../server/catalog/index";
import type { CatalogModel, CatalogSnapshot } from "../../server/catalog/schema";
import { GatewayError } from "../../server/core/errors";
import { PICO_PER_MTOK } from "../../server/core/money";
import { createRng, hashString } from "../../server/core/rng";
import { tierRank } from "../../server/research/affinity";
import { assessRequest } from "../../server/router/assess";
import { candidateFromProfile, featureVector } from "../../server/router/learned/features";
import { planRoute } from "../../server/router/plan";
import { queryFromText } from "../../server/router/prior/query";
import { priorDecision, scoreCandidate } from "../../server/router/prior/score";
import type { PriorArtifact } from "../../server/router/prior/types";
import {
  categoryForRequest, filterEndpoints, parseRequest, unique,
  type Candidate, type RouteContext, type RouteRequest,
} from "../../server/router/stages";

export const FIXED_BASELINES = ["rules", "smart", "legacy-ranker", "frozen-prior", "random", "always-largest"] as const;

type OfflineContext = Omit<RouteContext, "assumeAvailable" | "configuredProviders" | "health" | "stats">;

export function panelCatalog(snapshot: CatalogSnapshot, ids: readonly string[]): CatalogIndex {
  const wanted = new Set(ids);
  const models = snapshot.models.filter((model) => wanted.has(model.id));
  if (wanted.size !== ids.length || models.length !== ids.length) throw new Error("Evaluation pool must have distinct canonical catalog IDs.");
  const endpoints = snapshot.endpoints.filter((endpoint) => wanted.has(endpoint.modelId));
  const providerIds = new Set(endpoints.map((endpoint) => endpoint.providerId));
  const providers = snapshot.providers.filter((provider) => providerIds.has(provider.id));
  return CatalogIndex.fromSnapshot({
    ...snapshot, models, endpoints, providers,
    counts: { models: models.length, endpoints: endpoints.length, providers: providers.length },
  });
}

function plannedIds(request: RouteRequest, context: RouteContext): string[] {
  try {
    const plan = planRoute(request, context);
    const picks = plan.trace.recommendations ?? plan.attempts;
    return unique(picks.map(({ modelId }) => modelId)).slice(0, 3);
  } catch (error) {
    if (error instanceof GatewayError && error.code === "model_not_found") return [];
    throw error;
  }
}

function cheapestByModel(candidates: readonly Candidate[]): Map<string, Candidate> {
  const choices = new Map<string, Candidate>();
  for (const candidate of candidates) {
    const current = choices.get(candidate.modelId);
    if (!current || blendedPico(candidate.endpoint) < blendedPico(current.endpoint) ||
        (blendedPico(candidate.endpoint) === blendedPico(current.endpoint) && candidate.endpoint.id < current.endpoint.id)) {
      choices.set(candidate.modelId, candidate);
    }
  }
  return choices;
}

function largestFirst(choices: ReadonlyMap<string, Candidate>, models: ReadonlyMap<string, CatalogModel>, context: OfflineContext): string[] {
  const rank = (id: string) => tierRank(models.get(id)?.sizeClass ?? context.research?.get(id)?.tier ?? "medium");
  return [...choices.values()].sort((a, b) => rank(b.modelId) - rank(a.modelId) ||
    blendedPico(a.endpoint) - blendedPico(b.endpoint) || a.modelId.localeCompare(b.modelId))
    .slice(0, 3).map(({ modelId }) => modelId);
}

export function createPolicyEvaluator(input: {
  context: OfflineContext;
  prior: PriorArtifact;
}) {
  const { context, prior } = input;
  const models = new Map(context.catalog.listModels().map((model) => [model.id, model]));
  const configured = new Set(context.catalog.listProviders().map(({ id }) => id));
  const planContext: RouteContext = { ...context, configuredProviders: new Set(), assumeAvailable: true };

  return (prompt: { promptHash: string; text: string }) => {
    const request: RouteRequest = {
      model: "router/rules", messages: [{ role: "user", content: prompt.text }], inputModalities: ["text"],
    };
    const parsed = parseRequest(request, context.policy);
    const features = parsed.features;
    const assessment = assessRequest(request.messages!, features, { modalities: ["text"] });
    const { kept, rejected } = filterEndpoints([...models.values()], {
      request, features, provider: parsed.provider, requirements: {}, smart: true,
      configuredProviders: configured, now: context.now,
      ...(context.research ? { research: context.research } : {}),
      ...(context.gates ? { gates: context.gates } : {}),
    }, context.catalog);
    const choices = cheapestByModel(kept);
    const eligible = [...choices.keys()].sort();
    const excluded = [...models.keys()].filter((id) => !choices.has(id)).map((id) => ({
      id,
      reasons: context.catalog.getEndpoints(id).length === 0 ? ["no_catalog_endpoint"]
        : unique(rejected.filter((row) => row.modelId === id).map((row) => row.reason)).sort(),
    }));
    const rules = plannedIds(request, planContext);
    const category = categoryForRequest(features);
    const query = queryFromText(prompt.text);
    const probabilities = [...choices.values()].flatMap(({ modelId, endpoint }) => {
      const model = candidateFromProfile(context.research?.get(modelId) ?? null, category, {
        pricePerMTok: blendedPico(endpoint) / PICO_PER_MTOK, contextLength: endpoint.contextLength,
        hasTools: endpoint.supportedParameters.includes("tools"),
      });
      if (model.evidenceCode === 0) return [];
      const probability = scoreCandidate(prior, category, query, featureVector(model, { promptTokens: features.promptTokensEst }));
      return probability === null ? [] : [{ modelId, probability }];
    }).sort((a, b) => b.probability - a.probability || a.modelId.localeCompare(b.modelId));
    // With fewer than two evidenced choices, there is no margin to test.
    const decision = probabilities.length < 2 ? null : priorDecision({
      artifact: prior, category, query,
      topProbability: probabilities[0]!.probability, secondProbability: probabilities[1]!.probability,
    });
    const promptSeed = Number.parseInt(hashString(`${context.seed}:${prompt.promptHash}`), 16);
    return {
      eligible,
      excluded,
      picks: {
        rules,
        smart: plannedIds({ ...request, model: "router/smart" }, planContext),
        "legacy-ranker": context.ranker ? plannedIds({ ...request, model: "router/best" }, planContext) : null,
        "frozen-prior": decision?.usePrior ? probabilities.slice(0, 3).map(({ modelId }) => modelId) : rules,
        random: createRng(promptSeed).shuffle(eligible).slice(0, 3),
        "always-largest": largestFirst(choices, models, context),
      },
      priorDecision: decision?.reason ?? "too_few_evidenced_choices",
      strata: {
        task: assessment.task,
        length: features.promptTokensEst <= 128 ? "0–128" : features.promptTokensEst <= 512 ? "129–512" : "513+",
        format: assessment.structuredOutput ? "JSON requested in text" : features.codeFenceCount > 0 ? "text with code fence" : "text",
      },
    };
  };
}
