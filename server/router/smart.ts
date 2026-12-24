import type { CatalogIndex } from "../catalog/index";
import type { Modality, SizeClass } from "../catalog/schema";
import { costPico, picoPerTokenFromPerMTok, usdFromPico } from "../core/money";
import type { RequestAssessment } from "./assess";
import type { Candidate, RouteContext } from "./stages";
import { hasEnoughData } from "./stats";
import { preferenceSignal } from "../labels/labels";
import { agentTaskCostUsd } from "./value/agent";
import { estimateAgentValue, estimateValue, isSpecialPurpose } from "./value/rank";

export interface SmartRecommendation {
  modelId: string;
  modelName: string;
  providerId: string;
  providerName: string;
  configured: boolean;
  estimatedCostUsd: number | null;
  /** "user" when the user's Compare top 3 picks for this task moved the ranking. */
  evidence: "user" | "benchmark" | "catalog";
  reasoning: string[];
  surface: "gateway" | "native";
}

export function gatewayModalities(candidate: Candidate, catalog: CatalogIndex): readonly Modality[] {
  return candidate.endpoint.inputModalities
    ?? catalog.getModel(candidate.modelId)?.modalities.input.filter((modality) => modality === "text" || modality === "image")
    ?? [];
}

const CLASS_FIT: Record<RequestAssessment["complexity"], Record<SizeClass, number>> = {
  simple: { tiny: 20, small: 24, medium: 9, large: 2, frontier: 0 },
  moderate: { tiny: 2, small: 10, medium: 22, large: 19, frontier: 15 },
  complex: { tiny: 0, small: 2, medium: 12, large: 23, frontier: 27 },
};

function costPhrase(usd: number): string {
  if (usd === 0) return "at no token cost";
  return usd < 0.0001 ? "for less than $0.0001" : `at about $${Number(usd.toPrecision(2))}`;
}

/** Ranks a model of unknown ability below every model that can be placed at a sane price. */
const UNPLACED = -1_000;

/**
 * A provider nobody has connected that lists a paid model at $0 is not taken at its word: the
 * offer is ranked at the model's middle paid price. Local runtimes and connected providers are.
 */
function suspectFreePrice(endpoint: Candidate["endpoint"], ctx: RouteContext): { promptPico: number; completionPico: number } | null {
  if (!ctx.value || endpoint.pricing.promptPico > 0 || endpoint.pricing.completionPico > 0) return null;
  if (ctx.configuredProviders.has(endpoint.providerId) || ctx.catalog.getProvider(endpoint.providerId)?.kind === "local") return null;
  const paid = ctx.catalog.getEndpoints(endpoint.modelId).map(({ pricing }) => pricing).filter((pricing) => pricing.completionPico > 0)
    .sort((a, b) => a.completionPico - b.completionPico);
  return paid[Math.floor(paid.length / 2)] ?? null;
}

/** The endpoint's price for this prompt, with the published long-context rate where it applies. */
function requestPricing({ modelId, endpoint }: Candidate, ctx: RouteContext, promptTokens: number) {
  const research = ctx.catalog.getModel(modelId)?.research;
  const facts = research?.facts;
  const long = endpoint.providerId === research?.id.split("/")[0]
    && typeof facts?.long_context_threshold_tokens === "number"
    && typeof facts.long_context_input_price === "number"
    && typeof facts.long_context_output_price === "number"
    && promptTokens > facts.long_context_threshold_tokens;
  const usual = suspectFreePrice(endpoint, ctx);
  if (usual) return { long: false, suspect: true, pricing: { ...endpoint.pricing, ...usual } };
  return { long, suspect: false, pricing: long ? {
    ...endpoint.pricing,
    promptPico: picoPerTokenFromPerMTok(facts.long_context_input_price as number),
    completionPico: picoPerTokenFromPerMTok(facts.long_context_output_price as number),
  } : endpoint.pricing };
}

function displayEvidence(category: string): string {
  return category === "code" ? "coding" : category;
}

export function rankSmartCandidates(
  kept: readonly Candidate[],
  ctx: RouteContext,
  assessment: RequestAssessment,
  promptTokens: number,
  providerOrder: readonly string[] = [],
  inlineGeminiMedia = false,
  prompt?: { text: string; maxTokens?: number; agentWork?: boolean },
): { ordered: Candidate[]; recommendations: SmartRecommendation[] } {
  const providerPriority = new Map(providerOrder.map((provider, index) => [provider, index]));
  const pricings = kept.map((candidate) => requestPricing(candidate, ctx, promptTokens));
  // An agent task is priced as a whole. The long-context rate is left out: it depends on each step.
  const agentCosts = ctx.value && prompt?.agentWork
    ? kept.map(({ endpoint }) => agentTaskCostUsd(suspectFreePrice(endpoint, ctx) ?? endpoint.pricing)) : undefined;
  const values = ctx.value && agentCosts
    ? estimateAgentValue(kept.map(({ modelId }, at) => ({ modelId, costUsd: agentCosts[at]! })), ctx.policy.defaults.utility, ctx.value, ctx.catalog)
    : ctx.value && prompt ? estimateValue(kept.map((candidate, at) => ({
    modelId: candidate.modelId,
    cost: (completionTokens) => usdFromPico(costPico({ promptTokens, completionTokens }, pricings[at]!.pricing)),
  })), {
    text: prompt.text, easy: assessment.task === "Greeting or small talk", preset: ctx.policy.defaults.utility,
    ...(prompt.maxTokens ? { maxTokens: prompt.maxTokens } : {}),
  }, ctx.value, ctx.catalog) : undefined;
  const eligible = kept.map((candidate, at) => {
    const value = values?.[at];
    const endpoint = candidate.endpoint;
    const model = ctx.catalog.getModel(candidate.modelId);
    const research = model?.research;
    const facts = research?.facts;
    const category = assessment.evidenceCategory;
    const measure = category ? research?.scores[category] : undefined;
    const observedCode = category === "code" && !measure ? research?.codeObservation : undefined;
    const indexed = category && !measure && !observedCode ? ctx.research?.get(candidate.modelId)?.categories[category] : undefined;
    const measuredProfile = indexed && indexed[1] >= 2 ? indexed : undefined;
    const classification = model?.sizeClass;
    const sizeScore = classification ? CLASS_FIT[assessment.complexity][classification] : 6;
    const { pricing, long: longPricing, suspect } = pricings[at]!;
    const textCost = agentCosts?.[at] ?? usdFromPico(costPico({ promptTokens, completionTokens: value?.outputTokens ?? assessment.estimatedOutputTokens }, pricing));
    const costPenalty = Math.min(36, Math.log1p(textCost * 10_000) * (assessment.complexity === "simple" ? 7 : 3));
    const stat = ctx.stats?.get(endpoint.id);
    const reliable = hasEnoughData(stat) && ctx.now - stat!.updatedAt < 7 * 86_400_000;
    const statPenalty = reliable ? (stat?.errorRateEwma ?? 0) * 22 + Math.min(8, (stat?.ttfbMsEwma ?? 0) / 600) : 0;
    const tierEvidence = measure ? 7 + 22 * measure.lower : observedCode ? 4 + 16 * observedCode.percent / 100
      : measuredProfile ? 4 + 14 * measuredProfile[0] : 0;
    const preference = preferenceSignal(ctx.preferences, assessment.task, candidate.modelId);
    const supported = gatewayModalities(candidate, ctx.catalog);
    const nativeOnly = !inlineGeminiMedia && assessment.modalities.some((modality) => modality !== "text" && !supported.includes(modality));
    const fit = values ? value?.points ?? UNPLACED : sizeScore + tierEvidence + (facts?.status === "active" ? 4 : 0)
      + (facts?.reasoning_mode_supported === true && assessment.complexity === "complex" ? 3 : 0) - costPenalty;
    const score = fit - statPenalty - Number(nativeOnly) * 4 + (preference?.term ?? 0);

    const why: string[] = [];
    if (preference) {
      why.push(`You picked this model in ${preference.wins} of ${preference.comparisons} side-by-side comparisons for ${assessment.task.toLowerCase()} prompts.`);
    }
    if (value) {
      why.push(assessment.task === "Greeting or small talk" ? "Any current model can answer a greeting, so the lowest cost wins."
        : agentCosts ? `Predicted ${Math.round(100 * value.chance)}% chance of finishing a typical coding-agent task, ${costPhrase(textCost)} for the whole task.`
        : `Predicted ${Math.round(100 * value.chance)}% chance of a right answer, ${costPhrase(textCost)}.`);
      why.push(value.ability.source === "published" ? "Its ability comes from the published Epoch Capabilities Index."
        : "It has no published index score, so its ability is a cautious estimate from its price, size and release date.");
    } else if (values) {
      why.push(isSpecialPurpose(candidate.modelId) ? "It is built for a special job, not general chat, so it ranks after general models."
        : "Its ability is unknown: no published score, price or size is listed.");
    } else if (measure && category) {
      why.push("Independent " + displayEvidence(category) + " results, with a conservative affinity of " + measure.lower.toFixed(2) + " on a 0–1 scale.");
    } else if (observedCode) {
      why.push("Scored " + observedCode.percent.toFixed(1) + "% on Epoch AI's " + observedCode.benchmark + " at " + observedCode.setting + ". This is one coding benchmark.");
    } else if (measuredProfile && category) {
      why.push(`Measured ${displayEvidence(category)} profile affinity of ${measuredProfile[0].toFixed(2)} on a 0–1 scale (evidence ${measuredProfile[1] === 3 ? "A" : "B"}).`);
    } else if (assessment.complexity === "simple") {
      why.push("Low-cost fit for a short reply" + (classification === "tiny" || classification === "small" ? " from the catalog's smaller tier." : "."));
    } else {
      why.push("Ranked using catalog capability, capacity, and estimated cost. Comparable task benchmark evidence is unavailable.");
    }
    if (suspect) why.push("This provider lists a $0 price for a paid model, so it is ranked at the model's usual price.");
    const attachments = assessment.modalities.filter((modality) => modality !== "text");
    if (attachments.length) why.push("Catalog supports " + attachments.join(", ") + " input" + (nativeOnly ? " on a native API surface." : " for this provider option."));
    if (assessment.structuredOutput) why.push("This option supports structured JSON output.");
    if (longPricing && !agentCosts) why.push("Text cost uses the published long context rate.");
    if (reliable && stat?.ttfbMsEwma !== null) why.push("Recent gateway timing and error observations contributed to the ranking.");
    const recommendation: SmartRecommendation = {
      modelId: candidate.modelId,
      modelName: model?.name ?? candidate.modelId,
      providerId: endpoint.providerId,
      providerName: ctx.catalog.getProvider(endpoint.providerId)?.name ?? endpoint.providerId,
      configured: ctx.configuredProviders.has(endpoint.providerId),
      estimatedCostUsd: attachments.length ? null : textCost,
      evidence: preference ? "user" : values ? value?.ability.source === "published" ? "benchmark" : "catalog" : measure || observedCode || measuredProfile ? "benchmark" : "catalog",
      reasoning: why,
      surface: nativeOnly ? "native" : "gateway",
    };
    return { candidate, score, textCost, recommendation, priority: providerPriority.get(endpoint.providerId) ?? providerOrder.length };
  });
  eligible.sort((a, b) => a.priority - b.priority || b.score - a.score || a.textCost - b.textCost
    || a.candidate.modelId.localeCompare(b.candidate.modelId)
    || a.candidate.endpoint.id.localeCompare(b.candidate.endpoint.id));
  const models = new Set<string>();
  const recommendations: SmartRecommendation[] = [];
  for (const row of eligible) {
    const key = (ctx.catalog.getModel(row.candidate.modelId)?.research?.id ?? row.candidate.modelId).toLowerCase();
    if (models.has(key)) continue;
    models.add(key);
    recommendations.push(row.recommendation);
    if (recommendations.length === 3) break;
  }
  return { ordered: eligible.map((row) => row.candidate), recommendations };
}
