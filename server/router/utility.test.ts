import { describe, expect, it } from "vitest";
import type { Tier } from "../research/types";
import {
  bootstrapLowerBound,
  escalationDecision,
  lowerBoundAffinity,
  paretoPrune,
  utilityScore,
  wilsonLowerBound,
} from "./utility";

describe("utility presets", () => {
  it("matches hand-computed scores", () => {
    // log10(1 + 100) = 2.004321...
    expect(utilityScore({ preset: "quality", affinity: 1, pricePerMTok: 100 })).toBeCloseTo(0.979957, 5);
    expect(utilityScore({ preset: "balanced", affinity: 1, pricePerMTok: 100 })).toBeCloseTo(0.799568, 5);
    expect(utilityScore({ preset: "cheapest", affinity: 1, pricePerMTok: 100 })).toBeCloseTo(-1.954321, 5);
    expect(utilityScore({ preset: "quality", affinity: 0, pricePerMTok: 0 })).toBe(0);
  });

  it("lets each preset win where it should", () => {
    const cheap = { affinity: 0.4, pricePerMTok: 0.1 };
    const strong = { affinity: 1, pricePerMTok: 100 };

    // Price dominates for `cheapest`; quality barely matters.
    expect(utilityScore({ preset: "cheapest", ...cheap })).toBeGreaterThan(
      utilityScore({ preset: "cheapest", ...strong }),
    );
    // And the reverse for `quality`.
    expect(utilityScore({ preset: "quality", ...strong })).toBeGreaterThan(
      utilityScore({ preset: "quality", ...cheap }),
    );
  });

  it("clamps negative prices and out-of-range affinity", () => {
    expect(utilityScore({ preset: "balanced", affinity: 5, pricePerMTok: -10 })).toBe(1);
    expect(utilityScore({ preset: "balanced", affinity: Number.NaN, pricePerMTok: 0 })).toBe(0);
  });
});

describe("lower confidence bounds", () => {
  it("computes the Wilson bound", () => {
    expect(wilsonLowerBound(10, 10)).toBeCloseTo(0.72246, 5);
    expect(wilsonLowerBound(5, 10)).toBeCloseTo(0.236589, 5);
    expect(wilsonLowerBound(0, 10)).toBe(0);
    expect(wilsonLowerBound(0, 0)).toBe(0);
  });

  it("is deterministic for a fixed seed and below the point mean", () => {
    const values = [0.9, 0.4, 0.7, 0.2, 0.8, 0.5];
    const first = bootstrapLowerBound(values, { seed: 7 });
    const second = bootstrapLowerBound(values, { seed: 7 });
    expect(first).toBe(second);
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    expect(first).toBeLessThan(mean);
    expect(bootstrapLowerBound(values, { seed: 7, alpha: 0.5 })).toBeGreaterThanOrEqual(first);
  });

  it("masks unknown evidence and discounts priors", () => {
    expect(lowerBoundAffinity(0.8, 0)).toBeNull();
    expect(lowerBoundAffinity(0.8, 3)).toBe(0.8);
    expect(lowerBoundAffinity(0.8, 2)).toBe(0.72);
    expect(lowerBoundAffinity(0.8, 1)).toBeCloseTo(0.56, 6);
    expect(lowerBoundAffinity(0.8, 2, { samples: [0.5, 0.6, 0.7], seed: 3 })).toBeLessThan(0.72);
  });
});

describe("Pareto pruning", () => {
  it("drops only dominated rows and keeps ties", () => {
    const rows = [
      { modelId: "a", utility: 0.8, cost: 2 },
      { modelId: "b", utility: 0.8, cost: 2 },
      { modelId: "dominated", utility: 0.5, cost: 3 },
      { modelId: "cheap", utility: 0.5, cost: 1 },
    ];
    expect(paretoPrune(rows).map((row) => row.modelId)).toEqual(["a", "b", "cheap"]);
  });

  it("never leaves a kept row dominated by another kept row", () => {
    const rngValues = [0.1, 0.9, 0.4, 0.7, 0.2, 0.6];
    const rows = rngValues.flatMap((utility, index) =>
      rngValues.map((costWeight, costIndex) => ({
        modelId: `${index}-${costIndex}`,
        utility,
        cost: costWeight * 10,
      })),
    );
    const kept = paretoPrune(rows);
    for (const row of kept) {
      for (const other of kept) {
        if (other.modelId === row.modelId) continue;
        expect(other.utility >= row.utility && other.cost <= row.cost).toBe(false);
      }
    }
  });
});

describe("verifier escalation", () => {
  const base = { enabled: true, verifierConfigured: true, verifierPassed: false, currentTier: "small" as Tier };

  it("escalates exactly one tier only on a verifier failure", () => {
    expect(escalationDecision(base)).toEqual({ escalate: true, reason: "ok", nextTier: "medium" });
    expect(escalationDecision({ ...base, enabled: false })).toMatchObject({ escalate: false, reason: "disabled" });
    expect(escalationDecision({ ...base, verifierConfigured: false })).toMatchObject({
      escalate: false,
      reason: "no_verifier",
    });
    expect(escalationDecision({ ...base, verifierPassed: true })).toMatchObject({
      escalate: false,
      reason: "no_failure",
    });
    expect(escalationDecision({ ...base, verifierPassed: null })).toMatchObject({
      escalate: false,
      reason: "no_failure",
    });
    expect(escalationDecision({ ...base, currentTier: "frontier" })).toMatchObject({
      escalate: false,
      reason: "max_tier",
    });
  });
});
