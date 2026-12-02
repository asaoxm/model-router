import { createRng } from "../core/rng";
import type { Tier } from "../research/types";

/**
 * Utility, lower confidence bounds, Pareto pruning, and verifier escalation.
 *
 * Everything here is pure and deterministic. Utility presets only reorder
 * candidates that already passed every hard gate, so no preset can rescue an
 * ineligible endpoint. An affinity is only trusted as much as its evidence:
 * measured (A/B) values are discounted, C-level priors are discounted further,
 * and D/unknown is masked instead of being treated as a zero.
 */

export const UTILITY_PRESETS = ["cheapest", "balanced", "quality"] as const;
export type UtilityPreset = (typeof UTILITY_PRESETS)[number];

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export interface UtilityScoreInput {
  preset: UtilityPreset;
  /** Lower-confidence-bound affinity in [0, 1]. */
  affinity: number;
  /** Blended USD per 1M tokens. */
  pricePerMTok: number;
}

/**
 * Hand-checkable utility. `logPrice` is bounded by construction (price is
 * clamped at 0), so no preset can produce an unbounded preference:
 *
 * - `cheapest`: price dominates, quality only breaks near-ties (0.05 weight).
 * - `balanced`: evidence-weighted quality minus a bounded price term (0.10).
 * - `quality`: quality dominates, price is a tie-breaker (0.01).
 */
export function utilityScore(input: UtilityScoreInput): number {
  const affinity = clamp01(input.affinity);
  const logPrice = Math.log10(1 + Math.max(0, input.pricePerMTok));
  switch (input.preset) {
    case "cheapest":
      return round6(-logPrice + 0.05 * affinity);
    case "quality":
      return round6(affinity - 0.01 * logPrice);
    case "balanced":
      return round6(affinity - 0.1 * logPrice);
  }
}

/**
 * Wilson score interval lower bound (95% by default). Used when a category has
 * binary pass/fail labels with a real sample count; the current research index
 * has no per-task outcomes, so this is exercised by tests and reserved for the
 * evaluation wave rather than applied to invented counts.
 */
export function wilsonLowerBound(successes: number, total: number, z = 1.96): number {
  if (!Number.isFinite(total) || total <= 0) return 0;
  const n = Math.max(1, Math.floor(total));
  const k = Math.max(0, Math.min(n, successes));
  const p = k / n;
  const z2 = z * z;
  const denominator = 1 + z2 / n;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n);
  return round6(clamp01((centre - margin) / denominator));
}

/**
 * Seeded bootstrap lower bound over graded labels (one value per benchmark).
 * Deterministic for a fixed seed: same values and seed -> same bound.
 */
export function bootstrapLowerBound(
  values: readonly number[],
  options: { seed: number; samples?: number; alpha?: number },
): number {
  const cleaned = values.filter((value) => Number.isFinite(value)).map(clamp01);
  if (cleaned.length === 0) return 0;
  if (cleaned.length === 1) return round6(cleaned[0]!);

  const samples = Math.max(1, options.samples ?? 500);
  const alpha = Math.max(0, Math.min(0.5, options.alpha ?? 0.05));
  const rng = createRng(options.seed >>> 0);
  const means: number[] = [];
  for (let sample = 0; sample < samples; sample++) {
    let sum = 0;
    for (let draw = 0; draw < cleaned.length; draw++) sum += cleaned[rng.int(cleaned.length)]!;
    means.push(sum / cleaned.length);
  }
  means.sort((a, b) => a - b);
  const index = Math.min(means.length - 1, Math.floor(alpha * means.length));
  return round6(means[index]!);
}

/** Evidence discount applied when no graded samples are available. */
export const EVIDENCE_DISCOUNT: Record<0 | 1 | 2 | 3, number> = {
  0: 0,
  1: 0.7,
  2: 0.9,
  3: 1,
};

/**
 * Conservative affinity for ranking. D/unknown returns null so the caller can
 * mask the candidate rather than score it as mediocre. A/B values with graded
 * samples use the bootstrap bound; otherwise the point value is discounted by
 * its evidence class and the caller is expected to say so.
 */
export function lowerBoundAffinity(
  affinity: number,
  evidence: 0 | 1 | 2 | 3,
  options: { samples?: readonly number[]; seed?: number } = {},
): number | null {
  if (evidence === 0) return null;
  if (options.samples && options.samples.length > 0) {
    return bootstrapLowerBound(options.samples, { seed: options.seed ?? 0 });
  }
  return round6(clamp01(affinity) * EVIDENCE_DISCOUNT[evidence]);
}

export interface ParetoRow {
  modelId: string;
  utility: number;
  cost: number;
}

/**
 * Drop rows that another row beats on both utility and cost (at least one
 * strictly). Equal rows are both kept, so the result never depends on order.
 */
export function paretoPrune<T extends ParetoRow>(rows: readonly T[]): T[] {
  return rows.filter(
    (row, index) =>
      !rows.some(
        (other, otherIndex) =>
          otherIndex !== index &&
          other.utility >= row.utility &&
          other.cost <= row.cost &&
          (other.utility > row.utility || other.cost < row.cost),
      ),
  );
}

export const TIER_LADDER: readonly Tier[] = ["tiny", "small", "medium", "large", "frontier"];

export type EscalationReason = "ok" | "disabled" | "no_verifier" | "no_failure" | "max_tier";

export interface EscalationInput {
  /** Policy switch. Escalation never happens on a hunch, only on this opt-in. */
  enabled: boolean;
  verifierConfigured: boolean;
  /** `null` means no verifier verdict was produced. */
  verifierPassed: boolean | null;
  currentTier: Tier;
}

export interface EscalationDecision {
  escalate: boolean;
  reason: EscalationReason;
  /** Exactly one tier step, never more. */
  nextTier: Tier | null;
}

/**
 * Verifier-based escalation: at most one tier step, and only when a verifier is
 * configured and actually returned a failure. A weak-looking answer is not a
 * failure, so it can never trigger this.
 */
export function escalationDecision(input: EscalationInput): EscalationDecision {
  if (!input.enabled) return { escalate: false, reason: "disabled", nextTier: null };
  if (!input.verifierConfigured) return { escalate: false, reason: "no_verifier", nextTier: null };
  if (input.verifierPassed !== false) return { escalate: false, reason: "no_failure", nextTier: null };
  const index = TIER_LADDER.indexOf(input.currentTier);
  const nextTier = index >= 0 ? TIER_LADDER[index + 1] : undefined;
  if (!nextTier) return { escalate: false, reason: "max_tier", nextTier: null };
  return { escalate: true, reason: "ok", nextTier };
}
