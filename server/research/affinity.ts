import type {
  Category,
  CategoryProfile,
  EvidenceLevel,
  MetricEvidence,
  Tier,
} from "./types";

/**
 * Capability affinity, computed only from cited benchmark results plus two
 * explicitly labelled inferences (same-family inheritance and a tier prior).
 *
 * The formula is fixed so two runs over the same evidence produce the same
 * number. Nothing here reads a model's marketing copy: descriptions are not
 * evidence.
 */

export type BenchmarkKey = "swebench_verified" | "aider_polyglot";

export interface BenchmarkSpec {
  key: BenchmarkKey;
  label: string;
  metric: string;
  sourceId: string;
  url: string;
  /** Fixed anchors: normalise(score) = clamp((score - lo) / (hi - lo), 0, 1). */
  lo: number;
  hi: number;
  note: string;
}

export const BENCHMARKS: Record<BenchmarkKey, BenchmarkSpec> = {
  swebench_verified: {
    key: "swebench_verified",
    label: "SWE-bench Verified",
    metric: "resolved",
    sourceId: "S4",
    url: "https://www.swebench.com/",
    lo: 0,
    hi: 85,
    note: "Agent+scaffold score; the scaffold, not only the model, decides part of the result.",
  },
  aider_polyglot: {
    key: "aider_polyglot",
    label: "Aider polyglot",
    metric: "pass_rate_2",
    sourceId: "S3",
    url: "https://aider.chat/docs/leaderboards/",
    lo: 0,
    hi: 85,
    note: "Second-attempt pass rate over 225 Exercism-style tasks.",
  },
};

/**
 * Which benchmarks feed which category, and with what weight. Weights are
 * renormalised over the metrics a model actually has, so a missing benchmark
 * lowers coverage instead of becoming a zero.
 */
export const CATEGORY_WEIGHTS: Record<Category, Partial<Record<BenchmarkKey, number>>> = {
  code: { swebench_verified: 0.45, aider_polyglot: 0.55 },
  "tool-use": { swebench_verified: 0.7, aider_polyglot: 0.3 },
  // Aider is single-turn editing, not summarisation; it is not evidence here.
  math: {},
  reasoning: {},
  knowledge: {},
  summarization: {},
  "long-context": {},
  "instruction-following": {},
  multilingual: {},
  vision: {},
  creative: {},
  "general-chat": { swebench_verified: 0.25, aider_polyglot: 0.25 },
};

/** Tier from parameter count when disclosed, otherwise from output price. */
export const PARAMETER_TIERS: { atLeast: number; tier: Tier }[] = [
  { atLeast: 200, tier: "frontier" },
  { atLeast: 30, tier: "large" },
  { atLeast: 8, tier: "medium" },
  { atLeast: 3, tier: "small" },
];

export const PRICE_TIERS: { atLeast: number; tier: Tier }[] = [
  { atLeast: 30, tier: "frontier" },
  { atLeast: 8, tier: "large" },
  { atLeast: 2, tier: "medium" },
  { atLeast: 0.4, tier: "small" },
];

/** Explicitly a C-level prior, not a measurement. */
export const TIER_PRIOR: Record<Tier, number> = {
  tiny: 0.35,
  small: 0.45,
  medium: 0.55,
  large: 0.68,
  frontier: 0.8,
};

export function tierRank(tier: Tier): number {
  return (TIERS_ORDER.indexOf(tier) + 0.5) / TIERS_ORDER.length;
}

const TIERS_ORDER: Tier[] = ["tiny", "small", "medium", "large", "frontier"];

export function tierFor(input: { parameters?: number | null; outputPricePerMTok: number }): Tier {
  if (typeof input.parameters === "number" && input.parameters > 0) {
    const billions = input.parameters >= 1_000_000_000 ? input.parameters / 1_000_000_000 : input.parameters;
    for (const band of PARAMETER_TIERS) if (billions >= band.atLeast) return band.tier;
    return "tiny";
  }
  for (const band of PRICE_TIERS) if (input.outputPricePerMTok >= band.atLeast) return band.tier;
  return "tiny";
}

export function normalise(score: number, lo: number, hi: number): number {
  if (!Number.isFinite(score) || hi <= lo) return 0;
  return clamp01((score - lo) / (hi - lo));
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

export function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Measured affinity for one category from benchmark evidence.
 * Returns null when the category has no permitted benchmark or the model has
 * no result for any benchmark that feeds it.
 */
export function measuredAffinity(
  category: Category,
  raw: Partial<Record<BenchmarkKey, { value: number; agent?: string; date?: string }>>,
): CategoryProfile | null {
  const weights = CATEGORY_WEIGHTS[category];
  const keys = Object.keys(weights) as BenchmarkKey[];
  const metrics: MetricEvidence[] = [];
  let weightSum = 0;
  let scoreSum = 0;

  for (const key of keys) {
    const value = raw[key]?.value;
    const spec = BENCHMARKS[key];
    const weight = weights[key] ?? 0;
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    const normalised = normalise(value, spec.lo, spec.hi);
    weightSum += weight;
    scoreSum += weight * normalised;
    metrics.push({
      benchmark: spec.label,
      metric: spec.metric,
      value,
      normalised: round3(normalised),
      sourceId: spec.sourceId,
      url: spec.url,
      ...(raw[key]?.agent ? { note: `${spec.note} Agent: ${raw[key]!.agent}.` } : { note: spec.note }),
    });
  }

  if (weightSum === 0) return null;

  return {
    affinity: round3(clamp01(scoreSum / weightSum)),
    evidence: "B",
    basis: `measured:${metrics.map((metric) => metric.benchmark).join("+")}`,
    metrics,
  };
}

/**
 * Inference path, used only when no benchmark covers the category.
 *
 * 1. A same-family sibling with measured evidence gives 0.85 x the sibling's
 *    measured affinity (C). It is a plausible prior, never a result.
 * 2. Otherwise the tier prior (C).
 *
 * Models that cannot accept the modality get `null` with evidence D.
 */
export function inferredAffinity(input: {
  category: Category;
  tier: Tier;
  siblingAffinity?: number | null;
  supportsModality: boolean;
}): CategoryProfile {
  if (!input.supportsModality) {
    return { affinity: null, evidence: "D", basis: "modality:unsupported", metrics: [] };
  }
  if (typeof input.siblingAffinity === "number") {
    return {
      affinity: round3(clamp01(input.siblingAffinity * 0.85)),
      evidence: "C",
      basis: "inherited:family",
      metrics: [],
    };
  }
  return {
    affinity: TIER_PRIOR[input.tier],
    evidence: "C",
    basis: "prior:tier",
    metrics: [],
  };
}

/** A measured category; otherwise inheritance from the family, otherwise the prior. */
export function profileCategory(input: {
  category: Category;
  tier: Tier;
  metrics: Partial<Record<BenchmarkKey, { value: number; agent?: string; date?: string }>>;
  siblingAffinity?: number | null;
  supportsModality: boolean;
}): CategoryProfile {
  return (
    measuredAffinity(input.category, input.metrics) ??
    inferredAffinity({
      category: input.category,
      tier: input.tier,
      ...(typeof input.siblingAffinity === "number" ? { siblingAffinity: input.siblingAffinity } : {}),
      supportsModality: input.supportsModality,
    })
  );
}

export function evidenceValue(level: EvidenceLevel): number {
  switch (level) {
    case "A":
      return 1;
    case "B":
      return 0.85;
    case "C":
      return 0.6;
    default:
      return 0.25;
  }
}

export function evidenceCode(level: EvidenceLevel): 0 | 1 | 2 | 3 {
  return level === "A" ? 3 : level === "B" ? 2 : level === "C" ? 1 : 0;
}
