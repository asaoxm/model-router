import type { BenchItem, BenchTask, Candidate } from "../core/schemas";
import { candidateKey } from "../core/schemas";
import { costPerCorrectAnswer, costPerThousandTasks } from "../../core/money";
import { bootstrapMeanCI, median, p95 } from "./bootstrap";
import { paretoFrontier } from "./pareto";
import {
  DEFAULT_ENERGY_TABLE,
  ENERGY_CAVEAT,
  estimateEnergyWh,
  normalizeSizeClass,
  type EnergyTable,
} from "./energy";
import { isLowSample, wilsonInterval, type Interval } from "./wilson";
import { sampleSizeNote } from "./templates";
import type { PairwiseSummary } from "../pairwise";

export interface CandidateSummary {
  candidateKey: string;
  label: string;
  tasks: number;
  completed: number;
  errors: number;
  skipped: number;
  errorRate: number;
  /** Mean score 0..1, or null when nothing completed. */
  score: number | null;
  scoreCI: Interval | null;
  passRate: number | null;
  passCI: Interval | null;
  correctCount: number;
  costPico: number;
  costPer1kTasksPico: number;
  costPerCorrectPico: number | null;
  ttfbMedianMs: number | null;
  ttfbP95Ms: number | null;
  totalMedianMs: number | null;
  totalP95Ms: number | null;
  tokensPerSecMedian: number | null;
  /** Always an estimate, from a fixed coefficient table. */
  energyWhEstimate: number;
  bestValue: boolean;
  lowSample: boolean;
}

export interface RunSummary {
  candidates: CandidateSummary[];
  tasks: number;
  items: number;
  done: number;
  failed: number;
  skipped: number;
  pending: number;
  spendPico: number;
  stoppedAtBudget: boolean;
  lowSample: boolean;
  sampleNote: string;
  energy: { basis: "estimate"; tableVersion: string; caveat: string };
  /** Only on head-to-head runs; judged once, at finalization. */
  pairwise?: PairwiseSummary;
}

export function labelFor(candidate: Candidate): string {
  return candidate.kind === "model" ? candidate.modelId : candidate.routerId;
}

/** Aggregate completed items. Pure: the engine computes this at finalization. */
export function buildRunSummary(input: {
  items: readonly BenchItem[];
  tasks: readonly BenchTask[];
  candidates: readonly Candidate[];
  seed?: number;
  spendPico?: number;
  stoppedAtBudget?: boolean;
  /** Model id to catalog size class, so energy uses the right coefficient. */
  sizeClassByModel?: Readonly<Record<string, string>>;
  energyTable?: EnergyTable;
}): RunSummary {
  const energy = input.energyTable ?? DEFAULT_ENERGY_TABLE;
  const taskById = new Map(input.tasks.map((task) => [task.id, task]));
  const byCandidate = new Map<string, BenchItem[]>();
  for (const candidate of input.candidates) byCandidate.set(candidateKey(candidate), []);

  for (const item of input.items) {
    const bucket = byCandidate.get(item.candidateKey);
    if (bucket) bucket.push(item);
  }

  const candidates: CandidateSummary[] = [];
  for (const candidate of input.candidates) {
    const key = candidateKey(candidate);
    const items = byCandidate.get(key) ?? [];
    const completed = items.filter((item) => item.state === "done" && typeof item.score === "number");
    const failed = items.filter((item) => item.state === "failed" || Boolean(item.error)).length;
    const skipped = items.filter((item) => item.state === "skipped").length;
    // `none` tasks were never graded. Counting their placeholder score (1)
    // would inflate both the mean score and the pass rate, so they only
    // contribute latency and cost.
    const gradedItems = completed.filter((item) => taskById.get(item.taskId)?.scorer.kind !== "none");
    const scores = gradedItems.map((item) => item.score!);
    const passable = gradedItems.filter((item) => taskById.get(item.taskId)?.scorer.kind !== "judge");
    const correct = passable.filter((item) => item.score === 1).length;
    const costPico = items.reduce((sum, item) => sum + item.costPico + item.judgeCostPico, 0);
    const ttfb = completed.map((item) => item.ttfbMs).filter((value): value is number => typeof value === "number");
    const total = completed.map((item) => item.totalMs).filter((value): value is number => typeof value === "number");
    const tokensPerSec = completed
      .map((item) => {
        if (typeof item.tokensOut !== "number" || typeof item.totalMs !== "number") return null;
        const generationMs = item.totalMs - (item.ttfbMs ?? 0);
        return generationMs > 0 ? (item.tokensOut * 1000) / generationMs : null;
      })
      .filter((value): value is number => value !== null && Number.isFinite(value));
    const energyWhEstimate = completed.reduce((sum, item) => {
      const model = item.servedModel ?? (candidate.kind === "model" ? candidate.modelId : undefined);
      const sizeClass = normalizeSizeClass(model ? input.sizeClassByModel?.[model] : undefined);
      return sum + estimateEnergyWh(item.tokensIn ?? 0, item.tokensOut ?? 0, sizeClass, energy.whPer1kTokens);
    }, 0);
    const scoreMean = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null;
    const graded = scores.length > 0 && passable.length === 0;
    const passCI = passable.length > 0 ? wilsonInterval(correct, passable.length) : null;

    candidates.push({
      candidateKey: key,
      label: labelFor(candidate),
      tasks: new Set(items.map((item) => item.taskId)).size,
      completed: completed.length,
      errors: failed,
      skipped,
      errorRate: items.length ? failed / items.length : 0,
      score: scoreMean,
      scoreCI:
        scoreMean === null
          ? null
          : graded
            ? bootstrapMeanCI(scores, { seed: input.seed ?? 1 })
            : wilsonInterval(scores.filter((score) => score >= 0.5).length, scores.length),
      passRate: passable.length ? correct / passable.length : null,
      passCI,
      correctCount: correct,
      costPico,
      costPer1kTasksPico: costPerThousandTasks(costPico, Math.max(1, passable.length || completed.length)),
      costPerCorrectPico: costPerCorrectAnswer(costPico, correct),
      ttfbMedianMs: median(ttfb),
      ttfbP95Ms: p95(ttfb),
      totalMedianMs: median(total),
      totalP95Ms: p95(total),
      tokensPerSecMedian: median(tokensPerSec),
      energyWhEstimate,
      bestValue: false,
      lowSample: isLowSample(completed.length),
    });
  }

  const frontier = paretoFrontier(
    candidates
      .filter((candidate) => candidate.score !== null)
      .map((candidate) => ({ id: candidate.candidateKey, score: candidate.score!, costPico: candidate.costPer1kTasksPico })),
  );
  const best = new Set(frontier.map((point) => point.id));
  for (const candidate of candidates) candidate.bestValue = best.has(candidate.candidateKey);

  const done = input.items.filter((item) => item.state === "done").length;
  const failed = input.items.filter((item) => item.state === "failed").length;
  const skipped = input.items.filter((item) => item.state === "skipped").length;
  const pending = input.items.filter((item) => item.state === "pending" || item.state === "leased").length;
  const taskCount = new Set(input.items.map((item) => item.taskId)).size;

  return {
    candidates,
    tasks: taskCount,
    items: input.items.length,
    done,
    failed,
    skipped,
    pending,
    spendPico: input.spendPico ?? input.items.reduce((sum, item) => sum + item.costPico + item.judgeCostPico, 0),
    stoppedAtBudget: input.stoppedAtBudget ?? false,
    lowSample: taskCount < 50,
    sampleNote: sampleSizeNote(taskCount),
    energy: { basis: "estimate", tableVersion: energy.version, caveat: ENERGY_CAVEAT },
  };
}
