import { createRng } from "../../../core/rng";
import { tierRank } from "../../../research/affinity";
import { TIERS, type Tier } from "../../../research/types";
import type { ClassifierFeatures } from "../../classify";
import { matchRule, type PolicyConfig } from "../../policy";

/**
 * Baselines the prior must beat. `random` is seeded, `always-large` and
 * `always-small` are the size heuristics, and `rules` follows the policy's own
 * tier chain for the task. None of them looks at prompt-specific evidence.
 */

export type BaselineKind = "random" | "always-large" | "always-small" | "rules";

export interface BaselineEntry {
  id: string;
  tier: Tier;
  pricePerMTok: number;
}

function cheapest(entries: readonly BaselineEntry[]): BaselineEntry | null {
  if (entries.length === 0) return null;
  return [...entries].sort(
    (a, b) => a.pricePerMTok - b.pricePerMTok || a.id.localeCompare(b.id),
  )[0]!;
}

/** Tiers the matched policy rule (or the documented default chain) allows. */
export function rulesTiers(features: ClassifierFeatures, policy: PolicyConfig): Set<Tier> {
  const matched = matchRule(policy.rules, features);
  const chain = matched?.use.chain ?? ["medium", "large"];
  const allowed = new Set<Tier>();
  for (const item of chain) {
    const selector = policy.tiers[item];
    const classes = selector?.select?.sizeClass;
    if (classes?.length) {
      for (const sizeClass of classes) {
        if ((TIERS as readonly string[]).includes(sizeClass)) allowed.add(sizeClass as Tier);
      }
    } else if ((TIERS as readonly string[]).includes(item)) {
      allowed.add(item as Tier);
    }
  }
  return allowed;
}

export function baselinePick(
  kind: BaselineKind,
  entries: readonly BaselineEntry[],
  input: { features: ClassifierFeatures; policy: PolicyConfig; seed: number },
): string | null {
  if (entries.length === 0) return null;
  const sorted = [...entries].sort((a, b) => a.id.localeCompare(b.id));

  switch (kind) {
    case "random":
      return sorted[createRng(input.seed).int(sorted.length)]!.id;
    case "always-large": {
      const best = sorted.reduce((winner, entry) => (tierRank(entry.tier) > tierRank(winner.tier) ? entry : winner));
      const tied = sorted.filter((entry) => tierRank(entry.tier) === tierRank(best.tier));
      return cheapest(tied)!.id;
    }
    case "always-small": {
      const best = sorted.reduce((winner, entry) => (tierRank(entry.tier) < tierRank(winner.tier) ? entry : winner));
      const tied = sorted.filter((entry) => tierRank(entry.tier) === tierRank(best.tier));
      return cheapest(tied)!.id;
    }
    case "rules": {
      const allowed = rulesTiers(input.features, input.policy);
      const eligible = allowed.size === 0 ? sorted : sorted.filter((entry) => allowed.has(entry.tier));
      return cheapest(eligible.length > 0 ? eligible : sorted)!.id;
    }
  }
}
