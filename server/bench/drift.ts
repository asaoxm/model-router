/**
 * Drift re-runs (decision 0035): a finished benchmark is run again on a
 * schedule, and each new run is compared with the one before it, per model,
 * on the tasks both finished. Runs only on the local gateway, and only when
 * probes are on: the reserved budgets of the last 24 hours never exceed the
 * daily probe budget. Pure.
 */
import type { BenchItem, BenchTask } from "./core/schemas";
import { compareCandidates } from "./compare";
import { holm } from "./stats/holm";

export interface DriftSchedule {
  id: string;
  createdAt: number;
  sourceRunId: string;
  everyHours: number;
  /** Hard cap for each re-run, in pico-USD. */
  budgetPico: number;
  nextAt: number;
}

export interface DriftRun {
  scheduleId: string;
  runId: string;
  startedAt: number;
  /** The run's cap, reserved against the daily budget. */
  budgetPico: number;
}

export const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export interface DriftPlan {
  start: DriftSchedule[];
  /** Due but held back, with a template reason. */
  held: Array<{ schedule: DriftSchedule; reason: string }>;
}

export function reservedToday(runs: readonly DriftRun[], now: number): number {
  return runs.filter((run) => run.startedAt > now - DAY_MS).reduce((sum, run) => sum + run.budgetPico, 0);
}

/** Which due schedules may start now, oldest due first, within the daily budget. */
export function planDriftTick(input: {
  schedules: readonly DriftSchedule[];
  runs: readonly DriftRun[];
  now: number;
  dailyBudgetPico: number;
  /** Schedules whose last re-run has not finished. */
  busy: ReadonlySet<string>;
}): DriftPlan {
  let remaining = input.dailyBudgetPico - reservedToday(input.runs, input.now);
  const plan: DriftPlan = { start: [], held: [] };
  const due = input.schedules.filter((schedule) => schedule.nextAt <= input.now).sort((a, b) => a.nextAt - b.nextAt || a.id.localeCompare(b.id));
  for (const schedule of due) {
    if (input.busy.has(schedule.id)) {
      plan.held.push({ schedule, reason: "The last re-run has not finished." });
    } else if (schedule.budgetPico > remaining) {
      plan.held.push({ schedule, reason: "Today's probe budget is used up; it runs once the last 24 hours leave room." });
    } else {
      remaining -= schedule.budgetPico;
      plan.start.push(schedule);
    }
  }
  return plan;
}

export const nextRunAt = (schedule: Pick<DriftSchedule, "everyHours">, now: number) => now + schedule.everyHours * HOUR_MS;

export type DriftVerdict = "clearly-better" | "clearly-worse" | "no-clear-difference";

export interface DriftReport {
  beforeRunId: string;
  afterRunId: string;
  models: Array<{
    candidateKey: string;
    tasks: number;
    before: number;
    after: number;
    pValue: number;
    adjustedPValue: number;
    verdict: DriftVerdict;
  }>;
  summary: string;
}

/** Each model in the new run against itself in the run before, Holm across models. */
export function driftReport(input: {
  beforeRunId: string;
  afterRunId: string;
  before: readonly BenchItem[];
  after: readonly BenchItem[];
  tasks: readonly BenchTask[];
  candidateKeys: readonly string[];
}): DriftReport {
  const raw = input.candidateKeys.flatMap((key) => {
    const items = [
      ...input.before.filter((item) => item.candidateKey === key).map((item) => ({ ...item, candidateKey: "drift:before" })),
      ...input.after.filter((item) => item.candidateKey === key).map((item) => ({ ...item, candidateKey: "drift:after" })),
    ];
    const comparison = compareCandidates({ items, tasks: input.tasks, a: "drift:after", b: "drift:before" });
    return comparison ? [{ key, comparison }] : [];
  });
  const adjusted = holm(raw.map((entry) => entry.comparison.pValue));
  const models = raw.map(({ key, comparison }, index) => {
    const adjustedPValue = adjusted[index] ?? 1;
    const verdict: DriftVerdict = adjustedPValue >= 0.05 || comparison.scoreA === comparison.scoreB
      ? "no-clear-difference"
      : comparison.scoreA > comparison.scoreB ? "clearly-better" : "clearly-worse";
    return {
      candidateKey: key, tasks: comparison.tasks, before: comparison.scoreB, after: comparison.scoreA,
      pValue: comparison.pValue, adjustedPValue, verdict,
    };
  });
  return { beforeRunId: input.beforeRunId, afterRunId: input.afterRunId, models, summary: driftSummary(models) };
}

const label = (key: string) => key.replace(/^(model|router):/, "");

function driftSummary(models: DriftReport["models"]): string {
  if (!models.length) return "No model finished tasks in both runs.";
  const worse = models.filter((model) => model.verdict === "clearly-worse").map((model) => label(model.candidateKey));
  const better = models.filter((model) => model.verdict === "clearly-better").map((model) => label(model.candidateKey));
  const parts: string[] = [];
  if (worse.length) parts.push(`Clearly worse than the run before: ${worse.join(", ")}.`);
  if (better.length) parts.push(`Clearly better: ${better.join(", ")}.`);
  const steady = models.length - worse.length - better.length;
  if (steady) parts.push(`${steady} of ${models.length} model${models.length === 1 ? "" : "s"} showed no clear change.`);
  return parts.join(" ");
}
