import { vectorNorm, type QueryFeatures } from "./query";
import type { PriorArtifact } from "./types";

/**
 * Runtime scoring and the safety switch.
 *
 * The prior is only allowed to speak when it is both in distribution and
 * confident. Everything else returns a reason and the caller keeps the rules
 * policy. No prompt text is involved here, only the numeric query vector.
 */

export interface PriorDecision {
  usePrior: boolean;
  reason: "ok" | "unknown_category" | "ood_prompt_length" | "ood_turns" | "empty_prompt" | "low_confidence";
  probability: number;
  margin: number;
}

function sigmoid(value: number): number {
  if (value >= 0) return 1 / (1 + Math.exp(-value));
  const exp = Math.exp(value);
  return exp / (1 + exp);
}

export function scoreCandidate(
  artifact: PriorArtifact,
  category: string,
  query: QueryFeatures,
  candidateVector: readonly number[],
): number | null {
  const weights = artifact.model.weights[category];
  const calibration = artifact.calibration[category];
  if (!weights || !calibration) return null;
  const combined = [1, ...query.vector, ...candidateVector.slice(1)];
  let score = 0;
  for (let index = 0; index < weights.length; index++) score += (weights[index] ?? 0) * (combined[index] ?? 0);
  const probability = sigmoid(calibration.a * score + calibration.b);
  return Math.min(1, Math.max(0, Number(probability.toFixed(6))));
}

export function priorDecision(input: {
  artifact: PriorArtifact;
  category: string;
  query: QueryFeatures;
  topProbability: number;
  secondProbability: number;
}): PriorDecision {
  const { artifact, category, query } = input;
  if (!artifact.model.weights[category]) {
    return { usePrior: false, reason: "unknown_category", probability: input.topProbability, margin: 0 };
  }
  if (query.promptTokens > artifact.ood.maxPromptTokens) {
    return { usePrior: false, reason: "ood_prompt_length", probability: input.topProbability, margin: 0 };
  }
  if (query.turns > artifact.ood.maxTurns) {
    return { usePrior: false, reason: "ood_turns", probability: input.topProbability, margin: 0 };
  }
  if (query.textLength === 0 || vectorNorm(query.vector) === 0) {
    return { usePrior: false, reason: "empty_prompt", probability: input.topProbability, margin: 0 };
  }

  const margin = Math.abs(input.topProbability - input.secondProbability);
  if (margin < artifact.ood.minMargin) {
    return { usePrior: false, reason: "low_confidence", probability: input.topProbability, margin: Number(margin.toFixed(6)) };
  }
  return { usePrior: true, reason: "ok", probability: input.topProbability, margin: Number(margin.toFixed(6)) };
}
