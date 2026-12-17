import { builtinSuite } from "../../bench/sources/builtin";
import { hashString } from "../../core/rng";
import { classify } from "../classify";
import { contextFit, evidenceValue, featureVector, type RankCandidate } from "../learned/features";
import { utility } from "../learned/train";
import type { ResearchModelParsed } from "../../research/schema";
import type { Category, ResearchModel, Tier } from "../../research/types";
import { extractQuery, combineVectors, type QueryFeatures } from "./query";

/**
 * Dataset construction for the router prior.
 *
 * Labels are **not** invented preferences. They are the documented utility the
 * research knowledge base already justifies (measured evidence where it exists,
 * a tier/family prior elsewhere), evaluated per prompt with the prompt's real
 * length and structure. Three label classes are tracked separately and never
 * merged in the headline metric.
 */

export interface PriorModel {
  id: string;
  family: string;
  tier: Tier;
  affinity: Partial<Record<Category, number>>;
  evidence: Partial<Record<Category, 0 | 1 | 2 | 3>>;
  pricePerMTok: number;
  contextLength: number;
  hasTools: boolean;
  hasVision: boolean;
  hasReasoning: boolean;
  hasStructured: boolean;
  openWeights: boolean;
  updatedAt: string;
}

export interface PriorPrompt {
  id: string;
  text: string;
  category: Category;
  cluster: number;
}

export type PriorLabelClass = "measured" | "weak-affinity";

export interface PriorPair {
  x: number[];
  y: number[];
  betterId: string;
  worseId: string;
  category: Category;
  promptId: string;
  labelClass: PriorLabelClass;
  gap: number;
  modelHoldout: boolean;
  familyHoldout: boolean;
  clusterHoldout: boolean;
}

export interface SplitFunctions {
  modelHoldout: (modelId: string) => boolean;
  familyHoldout: (family: string) => boolean;
  clusterHoldout: (cluster: number) => boolean;
}

export const DEFAULT_SPLITS: SplitFunctions = {
  modelHoldout: (modelId) => Number.parseInt(hashString(modelId).slice(0, 4), 16) % 5 === 0,
  familyHoldout: (family) => Number.parseInt(hashString(family).slice(0, 4), 16) % 5 === 0,
  clusterHoldout: (cluster) => cluster === 0,
};

const TASK_CATEGORY: Record<string, Category> = {
  code: "code",
  math: "math",
  reasoning: "reasoning",
  knowledge: "knowledge",
  summarization: "summarization",
  general: "general-chat",
};

/** Research record -> the compact feature row the prior trains and scores on. */
export function priorModelFromResearch(record: ResearchModelParsed | ResearchModel): PriorModel {
  const affinity: PriorModel["affinity"] = {};
  const evidence: PriorModel["evidence"] = {};
  for (const [category, profile] of Object.entries(record.profile.categories) as [
    Category,
    ResearchModel["profile"]["categories"][Category],
  ][]) {
    if (profile.affinity === null) continue;
    affinity[category] = profile.affinity;
    evidence[category] = codeFor(profile.evidence);
  }

  const input = Number(record.pricing.inputPerMTok?.value ?? 0);
  const output = Number(record.pricing.outputPerMTok?.value ?? 0);

  return {
    id: record.id,
    family: record.family ?? record.vendor,
    tier: record.profile.tier,
    affinity,
    evidence,
    pricePerMTok: Number.isFinite(input + output) ? input + output : 0,
    contextLength: Number(record.limits.contextWindow?.value ?? 0),
    hasTools: record.features.tools?.value === true,
    hasVision: record.features.vision?.value === true || record.modalities.input.includes("image"),
    hasReasoning: record.features.reasoning?.value === true,
    hasStructured: record.features.structuredOutputs?.value === true,
    openWeights: record.architecture.openWeights?.value === true,
    updatedAt: record.provenance.updatedAt,
  };
}

function codeFor(level: "A" | "B" | "C" | "D"): 0 | 1 | 2 | 3 {
  return level === "A" ? 3 : level === "B" ? 2 : level === "C" ? 1 : 0;
}

/** The committed built-in suite is the only prompt-labelled corpus in the repo. */
export function promptsFromBuiltin(now = Date.UTC(2026, 0, 1)): PriorPrompt[] {
  return builtinSuite(now).tasks.map((task) => {
    const text = task.messages.map((message) => message.content).join("\n");
    const category = TASK_CATEGORY[task.category] ?? "general-chat";
    return { id: task.id, text, category, cluster: extractQuery(queryInput(text)).cluster };
  });
}

function queryInput(text: string) {
  const features = classify({ messages: [{ role: "user", content: text }] });
  return {
    text,
    promptTokens: features.promptTokensEst,
    turns: features.turns,
    hasTools: features.hasTools,
    hasImages: features.hasImages,
    hasJsonSchema: features.hasJsonSchema,
    taskType: features.taskType,
  };
}

export interface BuildPairsOptions {
  /** Maximum candidate models considered per prompt. */
  modelsPerPrompt?: number;
  /** Maximum adjacent pairs emitted per prompt, so one prompt cannot dominate. */
  maxPairsPerPrompt?: number;
  /** Minimum utility gap for a training pair. */
  minGap?: number;
  splits?: SplitFunctions;
}

/**
 * For each prompt, rank the models that have a real affinity for the prompt's
 * category and emit adjacent pairs. Models with no affinity/evidence entry are
 * skipped: an absent profile must not become a fabricated low score.
 */
export function buildPairs(
  models: readonly PriorModel[],
  prompts: readonly PriorPrompt[],
  options: BuildPairsOptions = {},
): PriorPair[] {
  const modelsPerPrompt = options.modelsPerPrompt ?? 30;
  const maxPairsPerPrompt = options.maxPairsPerPrompt ?? 10;
  const minGap = options.minGap ?? 0.001;
  const splits = options.splits ?? DEFAULT_SPLITS;
  const pairs: PriorPair[] = [];

  for (const prompt of prompts) {
    const query = extractQuery(queryInput(prompt.text));
    const ranked: { model: PriorModel; utility: number; vector: number[] }[] = [];

    for (const model of models) {
      const affinity = model.affinity[prompt.category];
      const evidence = model.evidence[prompt.category];
      if (typeof affinity !== "number" || evidence === undefined || evidence === 0) continue;
      const candidate = candidateFor(model, prompt.category);
      const score = utility({
        affinity,
        pricePerMTok: model.pricePerMTok,
        contextFitValue: contextFit(model.contextLength, { promptTokens: query.promptTokens }),
        evidence: evidenceValue(evidence),
      });
      ranked.push({ model, utility: score, vector: combineVectors(query.vector, featureVector(candidate, { promptTokens: query.promptTokens })) });
    }

    ranked.sort((a, b) => b.utility - a.utility || a.model.id.localeCompare(b.model.id));
    const top = ranked.slice(0, modelsPerPrompt);

    let emitted = 0;
    for (let index = 0; index + 1 < top.length && emitted < maxPairsPerPrompt; index++) {
      const better = top[index]!;
      const worse = top[index + 1]!;
      const gap = better.utility - worse.utility;
      if (gap <= minGap) continue;
      emitted++;
      const betterEvidence = better.model.evidence[prompt.category] ?? 0;
      const worseEvidence = worse.model.evidence[prompt.category] ?? 0;
      pairs.push({
        x: better.vector,
        y: worse.vector,
        betterId: better.model.id,
        worseId: worse.model.id,
        category: prompt.category,
        promptId: prompt.id,
        labelClass: betterEvidence >= 2 && worseEvidence >= 2 ? "measured" : "weak-affinity",
        gap: Number(gap.toFixed(6)),
        modelHoldout: splits.modelHoldout(better.model.id) && splits.modelHoldout(worse.model.id),
        familyHoldout: splits.familyHoldout(better.model.family) && splits.familyHoldout(worse.model.family),
        clusterHoldout: splits.clusterHoldout(prompt.cluster),
      });
    }
  }

  return pairs;
}

export function candidateFor(model: PriorModel, category: Category): RankCandidate {
  return {
    affinity: model.affinity[category] ?? 0,
    evidenceCode: model.evidence[category] ?? 0,
    pricePerMTok: model.pricePerMTok,
    contextLength: model.contextLength,
    hasTools: model.hasTools,
    hasVision: model.hasVision,
    hasReasoning: model.hasReasoning,
    hasStructured: model.hasStructured,
    openWeights: model.openWeights,
    tier: model.tier,
  };
}

export function queryForPrompt(prompt: PriorPrompt): QueryFeatures {
  return extractQuery(queryInput(prompt.text));
}
