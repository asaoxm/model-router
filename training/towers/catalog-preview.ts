import type { CatalogModel } from "../../server/catalog/schema";
import { assessRequest, type RequestAssessment } from "../../server/router/assess";
import { filterEndpoints, orderCandidates, parseRequest, type Candidate, type RouteContext, type RouteRequest } from "../../server/router/stages";
import { rankSmartCandidates, type SmartRecommendation } from "../../server/router/smart";
import { planWithLocalLlm, type LocalPlannerAssessment, type LocalPlannerInput, type LocalPlannerResult } from "./preview-planner";

const ASTRA_ID = "openai/gpt-6.2-astra";
const ASTRA_DOC = "https://developers.openai.com/api/docs/models/gpt-6.2-astra";
const PRIORITY = { simple: 0, moderate: 1, complex: 2, "very-complex": 3 } as const;
const SUPPLIED_ONLY = /\b(?:no|without|do not|don['’]t)\s+(?:do\s+|use\s+)?(?:external\s+|online\s+|web\s+)?(?:research|brows(?:e|ing)|search|outside sources)\b|\b(?:use|using|based on) only (?:the )?(?:provided|supplied|given) (?:data|information|sources?|text|documents?|materials?)\b/i;
const INTENSE = /\b(?:very (?:very )?complex|high.stakes|cross.system|production\b[\s-]+(?:migration|rollout)|complex multi.step)\b/i;

type Planner = (input: LocalPlannerInput) => Promise<LocalPlannerResult>;
type PreviewAssessment = Omit<RequestAssessment, keyof LocalPlannerAssessment> & LocalPlannerAssessment;
type Advice = LocalPlannerAssessment["research"];
type PreviewOption = Omit<SmartRecommendation, "surface"> & {
  surface: SmartRecommendation["surface"] | "local";
  tier: string | null;
  setup: "configured" | "needs-provider-credential" | "local-installed" | "local-runtime-unverified" | "native-api";
  credentialName?: string;
  localTag?: string;
  localReason?: string;
};

function optionKey(candidate: Candidate, ctx: RouteContext): string {
  return (ctx.catalog.getModel(candidate.modelId)?.research?.id ?? candidate.modelId).toLowerCase();
}

function uniqueModels(ordered: readonly Candidate[], ctx: RouteContext): Candidate[] {
  const seen = new Set<string>();
  return ordered.filter((candidate) => {
    const key = optionKey(candidate, ctx);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function measuredFit(model: CatalogModel | null, category: RequestAssessment["evidenceCategory"]): number {
  if (!category) return -1;
  const measured = model?.research?.scores[category]?.lower;
  if (measured !== undefined) return measured;
  return category === "code" && model?.research?.codeObservation ? model.research.codeObservation.percent / 100 : -1;
}

function unverifiedFreeOffer(candidate: Candidate, ctx: RouteContext): boolean {
  const { endpoint, modelId } = candidate;
  const facts = ctx.catalog.getModel(modelId)?.research?.facts;
  return endpoint.pricing.promptPico === 0 && endpoint.pricing.completionPico === 0 &&
    !endpoint.local && !modelId.endsWith(":free") &&
    ((typeof facts?.input_price === "number" && facts.input_price > 0) ||
      (typeof facts?.output_price === "number" && facts.output_price > 0));
}

function demandFloor(text: string, hints: RequestAssessment, tokens: number): PreviewAssessment {
  const constrained = SUPPLIED_ONLY.test(text);
  const research = constrained ? { recommended: false, reason: "The request limits the work to supplied material." } : hints.research;
  const exceptionallyComplex = hints.complexity === "complex" && (
    INTENSE.test(text) || tokens >= 20_000 ||
    (hints.planning.recommended && hints.decomposition.recommended && research.recommended)
  );
  return { ...hints, research, complexity: exceptionallyComplex ? "very-complex" : hints.complexity };
}

function applyLocalAssessment(floor: PreviewAssessment, local: LocalPlannerAssessment, text: string): PreviewAssessment {
  const keepRecommendation = (prior: Advice, proposed: Advice) => prior.recommended && !proposed.recommended ? prior : proposed;
  const task = local.task.length > 28 && text.toLowerCase().includes(local.task.toLowerCase()) ? floor.task : local.task;
  return {
    ...floor,
    task,
    complexity: PRIORITY[local.complexity] > PRIORITY[floor.complexity] ? local.complexity : floor.complexity,
    research: SUPPLIED_ONLY.test(text) ? floor.research : keepRecommendation(floor.research, local.research),
    planning: keepRecommendation(floor.planning, local.planning),
    decomposition: floor.decomposition.recommended && !local.decomposition.recommended ? floor.decomposition : local.decomposition,
  };
}

export async function previewCatalog(
  request: RouteRequest,
  ctx: RouteContext,
  planner: Planner | null = planWithLocalLlm,
) {
  const parsed = parseRequest(request, ctx.policy);
  const text = (request.messages ?? []).map(({ content }) => content).join("\n");
  const hints = assessRequest(request.messages ?? [], parsed.features, {
    ...(request.inputModalities ? { modalities: request.inputModalities } : {}),
    ...(request.max_tokens ? { maxTokens: request.max_tokens } : {}),
    ...(request.taskOverride ? { override: request.taskOverride } : {}),
  });
  const assessmentFloor = demandFloor(text, hints, parsed.features.promptTokensEst);
  const effectiveRequest = {
    ...request, hasJsonSchema: hints.structuredOutput,
    inputModalities: hints.modalities, hasImages: hints.modalities.includes("image"),
    max_tokens: request.max_tokens ?? hints.estimatedOutputTokens,
  };
  const filterInput = {
    request: effectiveRequest, features: parsed.features, provider: parsed.provider,
    requirements: {}, smart: true, now: ctx.now,
    ...(ctx.research ? { research: ctx.research } : {}),
    ...(ctx.health ? { health: ctx.health } : {}),
    ...(ctx.gates ? { gates: ctx.gates } : {}),
  };
  const models = ctx.catalog.listModels();
  const everyProvider = new Set(ctx.catalog.listProviders().map(({ id }) => id));
  const overall = filterEndpoints(models, { ...filterInput, configuredProviders: everyProvider, previewNative: true }, ctx.catalog);
  const configured = filterEndpoints(models, { ...filterInput, configuredProviders: ctx.configuredProviders }, ctx.catalog);
  const verifiedPriceRequired = parsed.provider.max_price?.prompt !== undefined || parsed.provider.max_price?.completion !== undefined;
  const knownPrice = (candidate: Candidate) => !unverifiedFreeOffer(candidate, ctx);
  const eligibleOffers = verifiedPriceRequired ? overall.kept.filter(knownPrice) : overall.kept;
  const configuredOffers = verifiedPriceRequired ? configured.kept.filter(knownPrice) : configured.kept;
  function staticOrder(candidates: readonly Candidate[]) {
    if (parsed.requestSort) {
      return orderCandidates(candidates, {
        sort: parsed.requestSort, provider: parsed.provider, features: parsed.features, seed: ctx.seed, now: ctx.now,
        ...(ctx.stats ? { stats: ctx.stats } : {}),
      });
    }
    const ordered = rankSmartCandidates(candidates, ctx, hints, parsed.features.promptTokensEst, parsed.provider.order).ordered;
    if (parsed.provider.order?.length) return ordered;
    return [...ordered.filter(knownPrice), ...ordered.filter((candidate) => !knownPrice(candidate))];
  }
  const ranked = uniqueModels(staticOrder(eligibleOffers), ctx);
  const ready = uniqueModels(staticOrder(configuredOffers), ctx);
  const astra = eligibleOffers.find(({ modelId, endpoint }) => modelId === ASTRA_ID && endpoint.providerId === "openai");
  const flexible = !parsed.requestSort && !parsed.provider.order?.length;
  const demanding = assessmentFloor.complexity !== "simple";
  const evidenceLane = demanding && flexible ? ranked
    .map((candidate) => ({ candidate, fit: measuredFit(ctx.catalog.getModel(candidate.modelId), hints.evidenceCategory) }))
    .filter(({ fit }) => fit >= 0)
    .sort((a, b) => b.fit - a.fit).slice(0, 2).map(({ candidate }) => candidate) : [];
  const shortlist = uniqueModels([
    ...ranked.slice(0, 5), ...evidenceLane, ...(demanding && flexible && astra ? [astra] : []), ...ready.slice(0, 2),
  ], ctx).slice(0, 10);

  function describe(candidate: Candidate, localReason?: string): PreviewOption {
    const model = ctx.catalog.getModel(candidate.modelId);
    const provider = ctx.catalog.getProvider(candidate.endpoint.providerId);
    const detail = rankSmartCandidates([candidate], ctx, hints, parsed.features.promptTokensEst).recommendations[0]!;
    const local = provider?.kind === "local";
    const setup = detail.surface === "native" ? "native-api" : local ? (detail.configured ? "local-installed" : "local-runtime-unverified") :
      (detail.configured ? "configured" : "needs-provider-credential");
    const unverifiedPrice = !knownPrice(candidate);
    return {
      ...detail,
      surface: local ? "local" : detail.surface,
      configured: setup === "configured" || setup === "local-installed",
      estimatedCostUsd: unverifiedPrice ? null : detail.estimatedCostUsd,
      reasoning: unverifiedPrice ? [...detail.reasoning, "This offer lists zero prices that conflict with the paid model's published rates."] : detail.reasoning,
      tier: candidate.modelId === ASTRA_ID ? "frontier" : model?.sizeClass ?? null,
      setup,
      ...((setup === "needs-provider-credential" || setup === "native-api") && provider?.auth.envVar ? { credentialName: provider.auth.envVar } : {}),
      ...(setup === "local-installed" ? { localTag: candidate.endpoint.upstreamModelId } : {}),
      ...(localReason ? { localReason } : {}),
    };
  }

  const result = planner && hints.task !== "Greeting or small talk" ? await planner({
    prompt: text,
    assessment: assessmentFloor,
    candidates: shortlist.map((candidate) => {
      const option = describe(candidate);
      const reference = candidate.modelId === ASTRA_ID ? " OpenAI flagship for especially difficult reasoning and coding." : "";
      return { id: option.modelId, tier: option.tier ?? "unknown", evidence: option.evidence,
        reasoning: option.reasoning[0] + reference };
    }),
  }) : null;
  const assessment = result?.source === "ollama" ? applyLocalAssessment(assessmentFloor, result.assessment, text) : assessmentFloor;
  const allowed = new Map(shortlist.map((candidate) => [candidate.modelId, candidate]));
  const localReasons = new Map<string, string>();
  const reordering = flexible && result?.source === "ollama" ? result.ranking.flatMap(({ id, reason }) => {
    const candidate = allowed.get(id);
    if (!candidate) return [];
    localReasons.set(id, reason);
    return [candidate];
  }) : [];
  const ordered = uniqueModels([...reordering, ...ranked], ctx);
  const readyByKey = new Map(ready.map((candidate) => [optionKey(candidate, ctx), candidate]));
  const reorderedReady = reordering.flatMap((candidate) => readyByKey.get(optionKey(candidate, ctx)) ?? []);
  const available = uniqueModels([...reorderedReady, ...ready], ctx).slice(0, 3).map((candidate) =>
    describe(candidate, localReasons.get(candidate.modelId)));
  const frontierReference = astra && assessment.complexity === "very-complex" && hints.evidenceCategory ? {
    ...describe(astra),
    source: ASTRA_DOC,
    guidance: "OpenAI positions this model for its hardest reasoning and coding work. Research tools depend on the chosen API surface.",
  } : null;
  return {
    mode: "offline-catalog-preview",
    assessment,
    planner: result?.source === "ollama" ? { source: "ollama", model: result.model, reranked: reordering.length > 0 } :
      { source: "catalog", reason: result?.reason ?? (planner ? "A greeting can use a direct shortlist." : "Local inference was disabled.") },
    coverage: { catalogModels: models.length, eligibleModels: ranked.length, eligibleProviderOffers: eligibleOffers.length,
      configuredModels: ready.length, localPlannerCandidates: result ? shortlist.length : 0 },
    overall: ordered.slice(0, 3).map((candidate) => describe(candidate, localReasons.get(candidate.modelId))),
    available,
    frontierReference,
  };
}
