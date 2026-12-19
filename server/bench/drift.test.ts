import { describe, expect, it } from "vitest";
import type { BenchItem, BenchTask } from "./core/schemas";
import { DAY_MS, driftReport, planDriftTick, type DriftSchedule } from "./drift";

const schedule = (id: string, nextAt: number, budgetPico: number): DriftSchedule =>
  ({ id, createdAt: 0, sourceRunId: "run", everyHours: 24, budgetPico, nextAt });

describe("drift re-runs", () => {
  it("starts due schedules within the daily budget, counting the last 24 hours", () => {
    const now = 10 * DAY_MS;
    const plan = planDriftTick({
      schedules: [schedule("late", now - 5, 40), schedule("early", now - 10, 40), schedule("later", now + 1, 1), schedule("busy", now - 20, 1)],
      runs: [{ scheduleId: "x", runId: "r0", startedAt: now - 1000, budgetPico: 30 }, { scheduleId: "x", runId: "old", startedAt: now - DAY_MS - 1, budgetPico: 1_000 }],
      now, dailyBudgetPico: 100, busy: new Set(["busy"]),
    });
    expect(plan.start.map((entry) => entry.id)).toEqual(["early"]);
    expect(plan.held.map((entry) => [entry.schedule.id, entry.reason.slice(0, 12)])).toEqual([
      ["busy", "The last re-"], ["late", "Today's prob"],
    ]);
  });

  it("compares each model with itself in the run before, Holm across models", () => {
    const tasks = Array.from({ length: 10 }, (_, index) => ({ id: `t${index}`, scorer: { kind: "exact" } }) as unknown as BenchTask);
    const items = (key: string, passes: (index: number) => boolean) => tasks.map((task, index) =>
      ({ taskId: task.id, candidateKey: key, state: "done", score: passes(index) ? 1 : 0, costPico: 0, judgeCostPico: 0 }) as unknown as BenchItem);
    const report = driftReport({
      beforeRunId: "a", afterRunId: "b", tasks, candidateKeys: ["model:x", "model:y"],
      before: [...items("model:x", () => true), ...items("model:y", (i) => i < 5)],
      after: [...items("model:x", () => false), ...items("model:y", (i) => i < 6)],
    });
    expect(report.models.map((model) => [model.candidateKey, model.before, model.after, model.verdict])).toEqual([
      ["model:x", 1, 0, "clearly-worse"], ["model:y", 0.5, 0.6, "no-clear-difference"],
    ]);
    expect(report.summary).toBe("Clearly worse than the run before: x. 1 of 2 models showed no clear change.");
  });
});
