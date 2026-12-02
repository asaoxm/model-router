import { tierRank } from "../../research/affinity";
import type { Category, ProfileEntry } from "../../research/types";
import type { ClassifierFeatures } from "../classify";

/**
 * Feature extraction for the learned router. The vector is fixed and small; the
 * trained artifact never sees a prompt, only routing-relevant numbers.
 *
 * Feature 0 is the bias. Every other feature is in [0, 1] so a single weight
 * vector is comparable across models of different price and size.
 */

export const FEATURE_NAMES = [
  "bias",
  "affinity",
  "evidence",
  "logPrice",
  "pricePerAffinity",
  "contextFit",
  "tools",
  "vision",
  "reasoning",
  "structured",
  "openWeights",
  "tier",
  "measured",
  "measuredAffinity",
] as const;

export type FeatureName = (typeof FEATURE_NAMES)[number];
export type FeatureVector = number[];

export interface RankCandidate {
  affinity: number;
  /** 0 = D, 1 = C, 2 = B, 3 = A. */
  evidenceCode: 0 | 1 | 2 | 3;
  /** Blended USD per 1M tokens (input + output). */
  pricePerMTok: number;
  contextLength: number;
  hasTools: boolean;
  hasVision: boolean;
  hasReasoning: boolean;
  hasStructured: boolean;
  openWeights: boolean;
  tier: ProfileEntry["tier"];
}

export interface RankNeeds {
  promptTokens: number;
  maxTokens?: number;
}

export function evidenceValue(code: 0 | 1 | 2 | 3): number {
  return code === 3 ? 1 : code === 2 ? 0.85 : code === 1 ? 0.6 : 0.25;
}

export function contextFit(contextLength: number, needs: RankNeeds): number {
  const required = Math.max(1, needs.promptTokens + (needs.maxTokens ?? 0));
  if (contextLength <= 0) return 0;
  const ratio = contextLength / required;
  return Math.max(0, Math.min(1, Math.log10(Math.max(1, ratio)) / 1.5));
}

export function featureVector(candidate: RankCandidate, needs: RankNeeds): FeatureVector {
  const price = Math.max(0, candidate.pricePerMTok);
  const affinity = Math.max(0, Math.min(1, candidate.affinity));
  return [
    1,
    affinity,
    evidenceValue(candidate.evidenceCode),
    Math.min(1, Math.log10(1 + price) / 2),
    Math.min(1, Math.log10(1 + price / (0.05 + affinity)) / 1.5),
    contextFit(candidate.contextLength, needs),
    candidate.hasTools ? 1 : 0,
    candidate.hasVision ? 1 : 0,
    candidate.hasReasoning ? 1 : 0,
    candidate.hasStructured ? 1 : 0,
    candidate.openWeights ? 1 : 0,
    tierRank(candidate.tier),
    candidate.evidenceCode >= 2 ? 1 : 0,
    // Interaction: a measured 0.9 is worth more than an inferred 0.9.
    affinity * evidenceValue(candidate.evidenceCode),
  ];
}

/**
 * Pick the capability category the request is really about. Structural signals
 * (images, tools, huge prompts) win over keywords, because they are hard
 * constraints rather than hints.
 */
export function categoryFor(features: ClassifierFeatures): Category {
  if (features.hasImages) return "vision";
  if (features.hasTools) return "tool-use";
  if (features.promptTokensEst > 100_000) return "long-context";
  switch (features.taskType) {
    case "code":
      return "code";
    case "math":
      return "math";
    case "reasoning":
      return "reasoning";
    case "knowledge":
      return "knowledge";
    case "summarization":
      return "summarization";
    default:
      return features.hasJsonSchema ? "instruction-following" : "general-chat";
  }
}

/**
 * Build a candidate from a research profile.
 *
 * A missing profile or category yields affinity 0 with evidence D. That is a
 * deliberate "no signal" marker, not a fabricated mediocre score: the prior
 * ranking masks these candidates entirely (`rankModels`), so they can never be
 * chosen because of an invented 0.3.
 */
export function candidateFromProfile(
  entry: ProfileEntry | null,
  category: Category,
  fallback: { pricePerMTok: number; contextLength: number; hasTools?: boolean },
): RankCandidate {
  const scored = entry?.categories[category];
  const features = new Set(entry?.features ?? []);
  return {
    affinity: scored?.[0] ?? 0,
    evidenceCode: (scored?.[1] ?? 0) as 0 | 1 | 2 | 3,
    pricePerMTok: entry ? entry.inputPerMTok + entry.outputPerMTok : fallback.pricePerMTok,
    contextLength: entry?.contextWindow || fallback.contextLength,
    hasTools: features.has("tools") || fallback.hasTools === true,
    hasVision: features.has("vision") || (entry?.modalities.input.includes("image") ?? false),
    hasReasoning: features.has("reasoning"),
    hasStructured: features.has("structuredOutputs"),
    openWeights: entry?.openWeights ?? false,
    tier: entry?.tier ?? "medium",
  };
}
