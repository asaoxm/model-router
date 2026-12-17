import { describe, expect, it } from "vitest";
import { wilsonInterval } from "./wilson";
import { bootstrapMeanCI, median, pairedBootstrapCI, p95 } from "./bootstrap";
import { mcnemarExact } from "./mcnemar";
import { holm } from "./holm";
import { paretoFrontier } from "./pareto";
import { chooseOracle, oracleRegret } from "./oracle";
import { ENERGY_CAVEAT, estimateEnergyWh, resolveEnergyTable } from "./energy";
import { comparisonSentence, isClearDifference, routingHeadline } from "./templates";
import { buildRunSummary } from "./summary";
import { buildRoutingReport } from "./report";
import type { BenchItem, BenchTask, Candidate } from "../core/schemas";

describe("Wilson interval", () => {
  it("matches a worked example (9 of 10)", () => {
    const interval = wilsonInterval(9, 10)!;
    expect(interval.low).toBeCloseTo(0.5959, 3);
    expect(interval.high).toBeCloseTo(0.9821, 3);
  });

  it("does not collapse at zero successes", () => {
    const interval = wilsonInterval(0, 10)!;
    expect(interval.low).toBe(0);
    expect(interval.high).toBeCloseTo(0.2775, 3);
  });

  it("returns null with no samples and rejects impossible counts", () => {
    expect(wilsonInterval(0, 0)).toBeNull();
    expect(() => wilsonInterval(11, 10)).toThrow();
  });
});

describe("bootstrap", () => {
  const values = [0, 1, 0, 1, 1, 0, 0, 1, 1, 1];

  it("is reproducible for a seed", () => {
    const a = bootstrapMeanCI(values, { seed: 7 });
    const b = bootstrapMeanCI(values, { seed: 7 });
    expect(a).toEqual(b);
  });

  it("brackets the sample mean", () => {
    const interval = bootstrapMeanCI(values, { seed: 7 })!;
    const mean = values.reduce((x, y) => x + y, 0) / values.length;
    expect(interval.low).toBeLessThanOrEqual(mean);
    expect(interval.high).toBeGreaterThanOrEqual(mean);
  });

  it("pairs by task and reports the mean difference", () => {
    const result = pairedBootstrapCI(
      [
        { a: 1, b: 0 },
        { a: 1, b: 1 },
        { a: 0, b: 0 },
      ],
      { seed: 3 },
    )!;
    expect(result.mean).toBeCloseTo(1 / 3, 10);
    expect(result.interval.low).toBeLessThanOrEqual(result.interval.high);
  });

  it("computes median and p95 by linear interpolation", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([])).toBeNull();
    expect(p95([1, 2, 3, 4, 5])).toBeCloseTo(4.8, 10);
  });
});

describe("McNemar exact", () => {
  it("matches the binomial tail for 10 vs 2", () => {
    expect(mcnemarExact(10, 2)).toBeCloseTo(158 / 4096, 10);
  });

  it("matches small hand-computed cases", () => {
    expect(mcnemarExact(9, 0)).toBeCloseTo(2 / 512, 12);
    expect(mcnemarExact(0, 9)).toBeCloseTo(2 / 512, 12);
    expect(mcnemarExact(0, 0)).toBe(1);
    expect(mcnemarExact(5, 5)).toBe(1);
  });

  it("does not overflow for large samples", () => {
    const p = mcnemarExact(400, 300);
    expect(p).toBeGreaterThan(0);
    expect(p).toBeLessThan(1);
  });
});

describe("Holm correction", () => {
  it("applies the step-down factor and keeps order", () => {
    expect(holm([0.01, 0.04, 0.03])).toEqual([0.03, 0.06, 0.06]);
  });

  it("caps at 1 and leaves a single test alone", () => {
    expect(holm([0.9])).toEqual([0.9]);
    // Holm adjusted p-values are monotone: once the first hits the cap, so does the rest.
    expect(holm([0.5, 0.6])).toEqual([1, 1]);
  });
});

describe("Pareto frontier", () => {
  it("keeps only non-dominated points, cheapest first", () => {
    const frontier = paretoFrontier([
      { id: "a", score: 0.9, costPico: 100 },
      { id: "b", score: 0.8, costPico: 50 },
      { id: "c", score: 0.7, costPico: 60 },
      { id: "d", score: 0.85, costPico: 150 },
    ]);
    expect(frontier.map((point) => point.id)).toEqual(["b", "a"]);
  });
});

describe("oracle", () => {
  const outcomes = [
    { modelId: "large", score: 1, costPico: 200 },
    { modelId: "medium", score: 0.9, costPico: 50 },
    { modelId: "small", score: 0.7, costPico: 10 },
  ];

  it("picks the cheapest model that meets the threshold", () => {
    expect(chooseOracle(outcomes, 0.8)?.modelId).toBe("medium");
    expect(chooseOracle(outcomes, 1)?.modelId).toBe("large");
  });

  it("falls back to the highest scorer when nobody qualifies", () => {
    const pick = chooseOracle(outcomes, 1.1);
    expect(pick?.modelId).toBe("large");
    expect(pick?.meetsThreshold).toBe(false);
  });

  it("computes regret against a hand-built oracle", () => {
    const oracleByTask = new Map([
      ["t1", { modelId: "small", score: 1, costPico: 10, meetsThreshold: true }],
      ["t2", { modelId: "small", score: 1, costPico: 10, meetsThreshold: true }],
    ]);
    const regret = oracleRegret(
      [
        { taskId: "t1", modelId: "small", costPico: 10, score: 1 },
        { taskId: "t2", modelId: "large", costPico: 100, score: 0.5 },
      ],
      oracleByTask,
    )!;
    expect(regret.avgExtraCostPico).toBe(45);
    expect(regret.avgQualityShortfall).toBe(0.25);
    expect(regret.routingAccuracy).toBe(0.5);
  });
});

describe("energy", () => {
  it("estimates from tokens and labels itself", () => {
    expect(estimateEnergyWh(1_000, 1_000, "large")).toBeCloseTo(0.5, 10);
    expect(ENERGY_CAVEAT).toContain("not a measurement");
  });

  it("uses a configured table and keeps the version", () => {
    const table = resolveEnergyTable({
      version: "site-v2",
      whPer1kTokens: { large: 1, unknown: 0.5 },
    });
    expect(table.version).toBe("site-v2");
    expect(table.whPer1kTokens.large).toBe(1);
    expect(table.whPer1kTokens.small).toBe(0.03);
    expect(estimateEnergyWh(2_000, 0, "large", table.whPer1kTokens)).toBeCloseTo(2, 10);
    expect(estimateEnergyWh(1_000, 0, "unknown", table.whPer1kTokens)).toBeCloseTo(0.5, 10);
  });
});

describe("summary templates", () => {
  it("only claims a clear difference with an adjusted p-value under 0.05", () => {
    expect(isClearDifference(0.04)).toBe(true);
    expect(isClearDifference(0.06)).toBe(false);
    expect(isClearDifference(undefined)).toBe(false);
    expect(comparisonSentence({ first: "A", second: "B", scoreDiffPoints: 3, costSavingPct: 78, adjustedP: 0.02, tasks: 100 })).toContain("clearly better");
    expect(comparisonSentence({ first: "A", second: "B", scoreDiffPoints: 3, costSavingPct: 78, adjustedP: 0.2, tasks: 100 })).toContain("No clear difference");
  });

  it("withholds the routing headline on small samples", () => {
    expect(routingHeadline({ routerLabel: "rules", baselineLabel: "large", qualityRetainedPct: 96, costPct: 41, tasks: 10 })).toBeNull();
    expect(routingHeadline({ routerLabel: "rules", baselineLabel: "large", qualityRetainedPct: 96, costPct: 41, tasks: 60 })).toBe(
      "rules kept 96% of large quality at 41% of the cost.",
    );
  });
});

function task(id: string, scorer: BenchTask["scorer"] = { kind: "numeric" }): BenchTask {
  return { id, suiteId: "s", index: 0, category: "math", messages: [{ role: "user", content: id }], scorer, expected: 1 };
}

function item(overrides: Partial<BenchItem> & Pick<BenchItem, "id" | "taskId" | "candidateKey" | "candidate">): BenchItem {
  return {
    runId: "r",
    repeatIdx: 0,
    state: "done",
    leasedUntil: null,
    attempts: 1,
    output: "1",
    score: 1,
    scoreDetail: null,
    finishReason: "stop",
    endpointId: null,
    providerServed: null,
    servedModel: null,
    ttfbMs: 100,
    totalMs: 300,
    tokensIn: 100,
    tokensOut: 100,
    costPico: 10,
    judgeCostPico: 0,
    error: null,
    requestLogId: null,
    ...overrides,
  };
}

describe("run summary", () => {
  const candidates: Candidate[] = [
    { kind: "model", modelId: "a/small" },
    { kind: "model", modelId: "a/large" },
  ];
  const tasks = [task("t1"), task("t2")];

  it("marks the best value and computes cost per correct answer", () => {
    const items = [
      item({ id: "1", taskId: "t1", candidateKey: "model:a/small", candidate: candidates[0]!, costPico: 10 }),
      item({ id: "2", taskId: "t2", candidateKey: "model:a/small", candidate: candidates[0]!, costPico: 10 }),
      item({ id: "3", taskId: "t1", candidateKey: "model:a/large", candidate: candidates[1]!, costPico: 100 }),
      item({ id: "4", taskId: "t2", candidateKey: "model:a/large", candidate: candidates[1]!, score: 0, costPico: 100 }),
    ];
    const summary = buildRunSummary({ items, tasks, candidates });
    const small = summary.candidates.find((c) => c.candidateKey === "model:a/small")!;
    const large = summary.candidates.find((c) => c.candidateKey === "model:a/large")!;
    expect(small.score).toBe(1);
    expect(small.costPerCorrectPico).toBe(10);
    expect(large.costPerCorrectPico).toBe(200);
    expect(small.bestValue).toBe(true);
    expect(large.bestValue).toBe(false);
    expect(summary.lowSample).toBe(true);
    expect(summary.energy.basis).toBe("estimate");
  });

  it("does not count ungraded (`none`) tasks as passes", () => {
    const mixed = [task("t1", { kind: "none" }), task("t2", { kind: "exact" })];
    const items = [
      item({ id: "1", taskId: "t1", candidateKey: "model:a/small", candidate: candidates[0]!, score: 1 }),
      item({ id: "2", taskId: "t2", candidateKey: "model:a/small", candidate: candidates[0]!, score: 0 }),
    ];
    const small = buildRunSummary({ items, tasks: mixed, candidates }).candidates[0]!;
    expect(small.completed).toBe(2);
    expect(small.passRate).toBe(0);
    expect(small.score).toBe(0);
    expect(small.correctCount).toBe(0);
  });

  it("reports errors without hiding completed work", () => {
    const items = [
      item({ id: "1", taskId: "t1", candidateKey: "model:a/small", candidate: candidates[0]! }),
      item({ id: "2", taskId: "t2", candidateKey: "model:a/small", candidate: candidates[0]!, state: "failed", score: null, error: "timeout" }),
    ];
    const summary = buildRunSummary({ items, tasks, candidates });
    const small = summary.candidates.find((c) => c.candidateKey === "model:a/small")!;
    expect(small.completed).toBe(1);
    expect(small.errors).toBe(1);
    expect(small.errorRate).toBe(0.5);
  });
});

describe("run summary energy by size class", () => {
  it("uses the size class of the served model", () => {
    const candidates: Candidate[] = [{ kind: "model", modelId: "a/large" }];
    const summary = buildRunSummary({
      items: [
        item({
          id: "1",
          taskId: "t1",
          candidateKey: "model:a/large",
          candidate: candidates[0]!,
          servedModel: "a/large",
          tokensIn: 500,
          tokensOut: 500,
        }),
      ],
      tasks: [task("t1")],
      candidates,
      sizeClassByModel: { "a/large": "large" },
      energyTable: resolveEnergyTable({ version: "site-v2", whPer1kTokens: { large: 1 } }),
    });
    expect(summary.candidates[0]!.energyWhEstimate).toBeCloseTo(1, 10);
    expect(summary.energy.tableVersion).toBe("site-v2");
  });
});

describe("routing report", () => {
  it("matches the hand-computed retention, savings, oracle and accuracy", () => {
    const tasks = [task("t1"), task("t2")];
    const small: Candidate = { kind: "model", modelId: "a/small" };
    const large: Candidate = { kind: "model", modelId: "a/large" };
    const router: Candidate = { kind: "router", routerId: "router/rules" };
    const items: BenchItem[] = [
      item({ id: "1", taskId: "t1", candidateKey: "model:a/small", candidate: small, costPico: 10 }),
      item({ id: "2", taskId: "t2", candidateKey: "model:a/small", candidate: small, costPico: 10 }),
      item({ id: "3", taskId: "t1", candidateKey: "model:a/large", candidate: large, costPico: 100 }),
      item({ id: "4", taskId: "t2", candidateKey: "model:a/large", candidate: large, costPico: 100 }),
      item({ id: "5", taskId: "t1", candidateKey: "router:router/rules", candidate: router, costPico: 10, servedModel: "a/small" }),
      item({ id: "6", taskId: "t2", candidateKey: "router:router/rules", candidate: router, costPico: 100, servedModel: "a/large" }),
    ];
    const report = buildRoutingReport({
      items,
      tasks,
      routerKey: "router:router/rules",
      baselineKey: "model:a/large",
    })!;
    expect(report.qualityRetained).toBe(1);
    expect(report.costSaved).toBeCloseTo(0.45, 10);
    expect(report.oracleRegret?.avgExtraCostPico).toBe(45);
    expect(report.oracleRegret?.routingAccuracy).toBe(0.5);
    expect(report.routingAccuracy).toBe(0.5);
    expect(report.energy).toEqual({ basis: "estimate", tableVersion: "estimate-v1" });
    expect(report.pareto.map((point) => point.id)).toContain("model:a/small");
    expect(report.pareto.map((point) => point.id)).not.toContain("model:a/large");
    expect(report.headline).toBeNull();
  });

  it("returns null when the two sides have no paired tasks", () => {
    expect(
      buildRoutingReport({
        items: [],
        tasks: [],
        routerKey: "router:router/rules",
        baselineKey: "model:a/large",
      }),
    ).toBeNull();
  });
});
