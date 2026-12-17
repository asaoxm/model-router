import type { BenchItem, BenchTask } from "../core/schemas";
import { median } from "./bootstrap";
import { DEFAULT_ENERGY_TABLE, estimateEnergyWh, normalizeSizeClass, type EnergyTable } from "./energy";
import { chooseOracle, oracleRegret, type ModelOutcome, type OraclePick, type OracleRegret, type RoutedOutcome } from "./oracle";
import { paretoFrontier, type FrontierPoint } from "./pareto";
import { routingHeadline } from "./templates";

export interface RoutingReport {
  routerKey: string;
  baselineKey: string;
  tasks: number;
  /** Router mean score / baseline mean score, 0..1+. */
  qualityRetained: number | null;
  /** 1 - router cost / baseline cost. */
  costSaved: number | null;
  latencySaved: number | null;
  energySaved: number | null;
  oracleRegret: OracleRegret | null;
  /** Convenience copy of `oracleRegret.routingAccuracy` for list views. */
  routingAccuracy: number | null;
  /** Quality/cost frontier over every candidate in the run. */
  pareto: FrontierPoint[];
  headline: string | null;
  note: string;
  energy: { basis: "estimate"; tableVersion: string };
}

interface TaskRollup {
  score: number;
  costPico: number;
  totalMs: number | null;
  tokens: number;
  sizeClass: string;
}

/** Collapse repeats into one number per task so pairs stay paired. */
function rollup(
  items: readonly BenchItem[],
  candidateKey: string,
  sizeClassByModel?: Readonly<Record<string, string>>,
): Map<string, TaskRollup> {
  const grouped = new Map<string, BenchItem[]>();
  for (const item of items) {
    if (item.candidateKey !== candidateKey) continue;
    if (item.state !== "done" || typeof item.score !== "number") continue;
    const bucket = grouped.get(item.taskId) ?? [];
    bucket.push(item);
    grouped.set(item.taskId, bucket);
  }
  const result = new Map<string, TaskRollup>();
  for (const [taskId, bucket] of grouped) {
    const servedModel = bucket.find((item) => item.servedModel)?.servedModel;
    result.set(taskId, {
      score: bucket.reduce((sum, item) => sum + item.score!, 0) / bucket.length,
      costPico: bucket.reduce((sum, item) => sum + item.costPico + item.judgeCostPico, 0) / bucket.length,
      totalMs: median(bucket.map((item) => item.totalMs).filter((value): value is number => typeof value === "number")),
      tokens: bucket.reduce((sum, item) => sum + (item.tokensIn ?? 0) + (item.tokensOut ?? 0), 0) / bucket.length,
      sizeClass: normalizeSizeClass(servedModel ? sizeClassByModel?.[servedModel] : undefined),
    });
  }
  return result;
}

function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function relativeSaving(baseline: number | null, candidate: number | null): number | null {
  if (baseline === null || candidate === null || baseline === 0) return null;
  return 1 - candidate / baseline;
}

/**
 * Compare a router candidate against a baseline (usually Large-only) and the
 * per-task oracle. Only tasks completed by both sides are used, so the
 * comparison stays paired.
 */
export function buildRoutingReport(input: {
  items: readonly BenchItem[];
  tasks: readonly BenchTask[];
  routerKey: string;
  baselineKey: string;
  /** Size classes by model id, from the catalog, for routing accuracy. */
  sizeClassByModel?: Readonly<Record<string, string>>;
  /** Overrides the default threshold (1 for pass/fail, 0.8 for graded). */
  threshold?: number;
  energyTable?: EnergyTable;
}): RoutingReport | null {
  const energy = input.energyTable ?? DEFAULT_ENERGY_TABLE;
  const router = rollup(input.items, input.routerKey, input.sizeClassByModel);
  const baseline = rollup(input.items, input.baselineKey, input.sizeClassByModel);
  if (router.size === 0 || baseline.size === 0) return null;

  const paired = [...router.keys()].filter((taskId) => baseline.has(taskId));
  const tasksById = new Map(input.tasks.map((task) => [task.id, task]));

  const routerScores = paired.map((taskId) => router.get(taskId)!.score);
  const baselineScores = paired.map((taskId) => baseline.get(taskId)!.score);
  const routerScoresMean = mean(routerScores);
  const baselineScoresMean = mean(baselineScores);
  const qualityRetained =
    routerScoresMean !== null && baselineScoresMean ? routerScoresMean / baselineScoresMean : null;

  const routerCost = mean(paired.map((taskId) => router.get(taskId)!.costPico));
  const baselineCost = mean(paired.map((taskId) => baseline.get(taskId)!.costPico));

  const routerLatency = median(paired.map((taskId) => router.get(taskId)!.totalMs).filter((v): v is number => v !== null));
  const baselineLatency = median(paired.map((taskId) => baseline.get(taskId)!.totalMs).filter((v): v is number => v !== null));

  const routerEnergy = mean(
    paired.map((taskId) => {
      const rollupValue = router.get(taskId)!;
      return estimateEnergyWh(rollupValue.tokens, 0, normalizeSizeClass(rollupValue.sizeClass), energy.whPer1kTokens);
    }),
  );
  const baselineEnergy = mean(
    paired.map((taskId) => {
      const rollupValue = baseline.get(taskId)!;
      return estimateEnergyWh(rollupValue.tokens, 0, normalizeSizeClass(rollupValue.sizeClass), energy.whPer1kTokens);
    }),
  );

  // Oracle: among evaluated models, per task.
  const modelKeys = [...new Set(input.items.map((item) => item.candidateKey))]
    .filter((key) => key.startsWith("model:"))
    .map((key) => ({ key, modelId: key.slice("model:".length) }));
  const outcomesByTask = new Map<string, ModelOutcome[]>();
  for (const { key, modelId } of modelKeys) {
    for (const [taskId, rollupValue] of rollup(input.items, key, input.sizeClassByModel)) {
      const bucket = outcomesByTask.get(taskId) ?? [];
      bucket.push({
        modelId,
        ...(input.sizeClassByModel?.[modelId] ? { sizeClass: input.sizeClassByModel[modelId] } : {}),
        score: rollupValue.score,
        costPico: rollupValue.costPico,
      });
      outcomesByTask.set(taskId, bucket);
    }
  }

  const oracleByTask = new Map<string, OraclePick>();
  for (const [taskId, outcomes] of outcomesByTask) {
    const task = tasksById.get(taskId);
    const threshold = input.threshold ?? (task?.scorer.kind === "judge" ? 0.8 : 1);
    const pick = chooseOracle(outcomes, threshold);
    if (pick) oracleByTask.set(taskId, pick);
  }

  const routed: RoutedOutcome[] = [];
  for (const item of input.items) {
    if (item.candidateKey !== input.routerKey || item.state !== "done" || typeof item.score !== "number") continue;
    const servedModel = item.servedModel ?? item.candidateKey;
    routed.push({
      taskId: item.taskId,
      modelId: servedModel,
      ...(input.sizeClassByModel?.[servedModel] ? { sizeClass: input.sizeClassByModel[servedModel] } : {}),
      costPico: item.costPico + item.judgeCostPico,
      score: item.score,
    });
  }

  const regret = oracleRegret(routed, oracleByTask);
  const pareto = paretoFrontier(
    [...new Set(input.items.map((item) => item.candidateKey))].flatMap((key) => {
      const values = rollup(input.items, key, input.sizeClassByModel);
      const scores = [...values.values()].map((value) => value.score);
      if (scores.length === 0) return [];
      const costPico = mean([...values.values()].map((value) => value.costPico));
      if (costPico === null) return [];
      return [{ id: key, score: mean(scores)!, costPico }];
    }),
  );
  const taskCount = paired.length;
  const headline =
    qualityRetained !== null && routerCost !== null && baselineCost !== null
      ? routingHeadline({
          routerLabel: input.routerKey.replace(/^router:/, "").replace(/^model:/, ""),
          baselineLabel: input.baselineKey.replace(/^router:/, "").replace(/^model:/, ""),
          qualityRetainedPct: qualityRetained * 100,
          costPct: baselineCost === 0 ? 0 : (routerCost / baselineCost) * 100,
          tasks: taskCount,
        })
      : null;

  return {
    routerKey: input.routerKey,
    baselineKey: input.baselineKey,
    tasks: taskCount,
    qualityRetained,
    costSaved: relativeSaving(baselineCost, routerCost),
    latencySaved: relativeSaving(baselineLatency, routerLatency),
    energySaved: relativeSaving(baselineEnergy, routerEnergy),
    oracleRegret: regret,
    routingAccuracy: regret?.routingAccuracy ?? null,
    pareto,
    headline,
    note:
      taskCount < 50
        ? "Fewer than 50 paired tasks: treat these ratios as a rough check."
        : "Ratios use paired tasks completed by both candidates.",
    energy: { basis: "estimate", tableVersion: energy.version },
  };
}
