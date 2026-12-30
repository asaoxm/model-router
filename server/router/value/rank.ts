/**
 * Ranks models by what a request is likely to get for its money: the chance of a right answer
 * times what a right answer is worth, minus the expected cost. Free local models and paid
 * cloud models are compared on the same scale.
 */
import type { CatalogIndex } from "../../catalog/index";
import { isModifiedCopy, makerOf } from "../model-identity";
import type { UtilityPreset } from "../utility";
import { abilityOf, type Ability, type AbilityFacts } from "./ability";
import { AGENT_TASK, AGENT_TASK_VALUE_USD, agentChance } from "./agent";
import { chanceOf, readPrompt, valueArtifactSchema, type PromptOutlook, type ValueArtifact } from "./predict";

/** What one right answer is worth in USD, by the policy's existing `utility` setting. */
export const ANSWER_VALUE_USD: Readonly<Record<UtilityPreset, number>> = { cheapest: 0.01, balanced: 0.1, quality: 1 };

/**
 * Points a model must gain on this prompt to replace the usual best model. Chosen on the
 * training halves of the public panel; small predicted gains there were mostly noise.
 */
export const SWITCH_MARGIN = 5;

/** Any current model can return a greeting, so price alone decides. */
const EASY: PromptOutlook = { direct: { ease: 9, tokens: 48 }, reasoning: { ease: 9, tokens: 48 } };

export interface ModelProfile {
  ability: Ability;
  reasoning: boolean;
  /** Average chance over the panel's typical prompts. */
  usualChance: number;
}

const kindOf = (profile: ModelProfile) => profile.reasoning ? "reasoning" as const : "direct" as const;

export interface ValueRouter {
  artifact: ValueArtifact;
  /** Null when nothing published or listed says how able the model is. */
  profile(catalog: CatalogIndex, modelId: string): ModelProfile | null;
  /** Makers with at least one model in the published index. */
  scoredMakers(catalog: CatalogIndex): ReadonlySet<string>;
}

export function parseValueArtifact(text: string): ValueArtifact {
  return valueArtifactSchema.parse(JSON.parse(text));
}

export function createValueRouter(artifact: ValueArtifact): ValueRouter {
  // Profiles depend only on the catalog snapshot, so each is worked out once per snapshot.
  const cache = new WeakMap<CatalogIndex, Map<string, ModelProfile | null>>();
  const makers = new WeakMap<CatalogIndex, ReadonlySet<string>>();
  const router: ValueRouter = {
    artifact,
    scoredMakers(catalog) {
      let scored = makers.get(catalog);
      if (!scored) {
        scored = new Set(catalog.listModels().filter(({ id }) => router.profile(catalog, id)?.ability.source === "published").map(({ id }) => makerOf(id)).filter(Boolean));
        makers.set(catalog, scored);
      }
      return scored;
    },
    profile(catalog, modelId) {
      let known = cache.get(catalog);
      if (!known) cache.set(catalog, known = new Map());
      const seen = known.get(modelId);
      if (seen !== undefined) return seen;
      const profile = describeModel(catalog, modelId, artifact);
      known.set(modelId, profile);
      return profile;
    },
  };
  return router;
}

const SPECIAL_PURPOSE = /(?:^|[-/_. ])(?:live|livetranslate|tts|images?|banana|lyria|translate|translation|mt|audio|realtime|embed(?:ding)?s?|nemoretriever|computer-use|transcribe|asr|whisper|deep-research|(?:safe)?guard|safety|moderation|ocr|robotics|rerank(?:er)?|customtools|base|svg)(?=[-_.: /]|$)/i;

/** Speech, image, search, filter and similar models. They may return text, but not to a chat prompt. */
export const isSpecialPurpose = (modelId: string): boolean => SPECIAL_PURPOSE.test(modelId);

/** What the catalog says about a model that helps to place it. Null for a model that is not in the catalog. */
export function modelFacts(catalog: CatalogIndex, modelId: string): AbilityFacts | null {
  const model = catalog.getModel(modelId);
  if (!model) return null;
  const endpoints = catalog.getEndpoints(modelId);
  // The middle paid price: one free or marked-up offer must not change how able a model looks.
  const prices = endpoints.map((endpoint) => endpoint.pricing.completionPico / 1e6).filter((price) => price > 0).sort((a, b) => a - b);
  const facts = model.research?.facts;
  const released = model.releaseDate ?? facts?.release_date;
  const size = model.paramsB ?? facts?.params_total_b;
  const reasoning = facts?.reasoning_mode_supported === true || endpoints.some((endpoint) => endpoint.supportedParameters.includes("reasoning"));
  return {
    names: [model.id, model.name, ...(model.research ? [model.research.id] : [])],
    reasoning,
    // Some listings carry 1970 for "no date".
    ...(typeof released === "string" && released >= "2015" ? { released } : {}),
    ...(prices.length ? { outputPerMTok: prices[Math.floor(prices.length / 2)]! } : {}),
    ...(typeof size === "number" ? { paramsB: size } : {}),
  };
}

function describeModel(catalog: CatalogIndex, modelId: string, artifact: ValueArtifact): ModelProfile | null {
  const facts = isSpecialPurpose(modelId) || isModifiedCopy(modelId) ? null : modelFacts(catalog, modelId);
  const ability = facts && abilityOf(facts, artifact.ability);
  if (!ability) return null;
  const { reasoning } = facts;
  const chances = artifact.typical.map((typical) => chanceOf(typical, ability, reasoning, artifact));
  return { ability, reasoning, usualChance: chances.reduce((sum, chance) => sum + chance, 0) / chances.length };
}

export interface ValueOption {
  modelId: string;
  /** Cost in USD of this option for the request's prompt and the given output tokens. */
  cost(outputTokens: number): number;
}

export interface ValueEstimate {
  chance: number;
  outputTokens: number;
  costUsd: number;
  /** 0 to 100 for a free model; lower as the cost approaches what an answer is worth. */
  points: number;
  ability: Ability;
}

export interface ValueRequest { text: string; easy: boolean; maxTokens?: number; preset: UtilityPreset }

/** One estimate per option for a whole coding-agent task, null where the model cannot be placed. */
export function estimateAgentValue(options: readonly { modelId: string; costUsd: number }[], preset: UtilityPreset, router: ValueRouter, catalog: CatalogIndex): (ValueEstimate | null)[] {
  return options.map(({ modelId, costUsd }) => {
    const ability = router.profile(catalog, modelId)?.ability;
    if (!ability) return null;
    const chance = agentChance(ability);
    return { chance, outputTokens: AGENT_TASK.output, costUsd, points: 100 * (chance - costUsd / AGENT_TASK_VALUE_USD[preset]), ability };
  });
}

/** One estimate per option, null where the model cannot be placed. The usual best model carries the switch margin. */
export function estimateValue(options: readonly ValueOption[], request: ValueRequest, router: ValueRouter, catalog: CatalogIndex): (ValueEstimate | null)[] {
  const { artifact } = router;
  const worth = ANSWER_VALUE_USD[request.preset];
  const limit = request.maxTokens ?? Infinity;
  const estimate = (option: ValueOption, profile: ModelProfile, outlook: PromptOutlook): ValueEstimate => {
    const outputTokens = Math.min(limit, Math.round(outlook[kindOf(profile)].tokens));
    const chance = chanceOf(outlook, profile.ability, profile.reasoning, artifact);
    const costUsd = option.cost(outputTokens);
    return { chance, outputTokens, costUsd, points: 100 * (chance - costUsd / worth), ability: profile.ability };
  };
  const profiles = options.map((option) => router.profile(catalog, option.modelId));
  const outlook = request.easy ? EASY : readPrompt(request.text, artifact);
  const estimates = options.map((option, at) => profiles[at] ? estimate(option, profiles[at], outlook) : null);
  if (request.easy) return estimates;

  const usualTokens = { direct: 0, reasoning: 0 };
  for (const typical of artifact.typical) {
    usualTokens.direct += Math.min(limit, typical.direct.tokens);
    usualTokens.reasoning += Math.min(limit, typical.reasoning.tokens);
  }
  usualTokens.direct = Math.round(usualTokens.direct / artifact.typical.length);
  usualTokens.reasoning = Math.round(usualTokens.reasoning / artifact.typical.length);

  let usual = -1;
  let best = -Infinity;
  options.forEach((option, at) => {
    const profile = profiles[at];
    if (!profile) return;
    const average = 100 * (profile.usualChance - option.cost(usualTokens[kindOf(profile)]) / worth);
    if (average > best) { best = average; usual = at; }
  });
  const usualModel = options[usual]?.modelId;
  return estimates.map((entry, at) => entry && options[at]!.modelId === usualModel ? { ...entry, points: entry.points + SWITCH_MARGIN } : entry);
}
