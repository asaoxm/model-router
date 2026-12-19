/**
 * Starts and drives drift re-runs on the local gateway (decision 0035). The
 * console drives ordinary runs step by step; nobody watches a scheduled one,
 * so this loop steps it to the end and finalizes it.
 */
import type { BenchEngine } from "./engine/engine";
import type { BenchStore } from "./core/storage";
import type { BenchRun } from "./core/schemas";
import type { Clock } from "../core/clock";
import { usdFromPico } from "../core/money";
import { nextRunAt, planDriftTick } from "./drift";

const ACTIVE: ReadonlySet<BenchRun["status"]> = new Set(["ready", "running", "finalizing"]);

export interface DriftRunnerOptions {
  store: Pick<BenchStore, "getRun" | "listDriftSchedules" | "saveDriftSchedule" | "listDriftRuns" | "saveDriftRun">;
  engine: Pick<BenchEngine, "createRun" | "start" | "runStep" | "finalize">;
  clock: Clock;
  dailyBudgetPico: number;
  log?: (line: string) => void;
}

export interface DriftRunner {
  /** Start every due schedule the daily budget allows, and resume re-runs a restart left behind. */
  tick(): Promise<{ started: string[]; held: string[] }>;
  /** Wait for the re-runs being driven; for tests and shutdown. */
  idle(): Promise<void>;
}

export function createDriftRunner(options: DriftRunnerOptions): DriftRunner {
  const driving = new Map<string, Promise<void>>();
  const log = options.log ?? (() => {});

  const drive = (scheduleId: string, runId: string) => {
    if (driving.has(scheduleId)) return;
    const work = (async () => {
      let run = await options.store.getRun(runId);
      if (run?.status === "ready") run = await options.engine.start(runId);
      for (let guard = 0; run && run.status === "running" && guard < 100_000; guard++) {
        const step = await options.engine.runStep(runId);
        if (step.needsFinalize || step.done) break;
      }
      run = await options.store.getRun(runId);
      if (run?.status === "finalizing") await options.engine.finalize(runId);
    })()
      .catch((error: unknown) => log(`[drift] re-run ${runId} stopped: ${(error as Error).message}`))
      .finally(() => driving.delete(scheduleId));
    driving.set(scheduleId, work);
  };

  return {
    async tick() {
      const now = options.clock.now();
      const [schedules, runs] = await Promise.all([options.store.listDriftSchedules(), options.store.listDriftRuns()]);
      const busy = new Set<string>(driving.keys());
      for (const schedule of schedules) {
        const latest = runs.filter((run) => run.scheduleId === schedule.id).at(-1);
        if (!latest || driving.has(schedule.id)) continue;
        const run = await options.store.getRun(latest.runId);
        if (run && ACTIVE.has(run.status)) {
          busy.add(schedule.id);
          drive(schedule.id, run.id);
        }
      }
      const plan = planDriftTick({ schedules, runs, now, dailyBudgetPico: options.dailyBudgetPico, busy });
      const started: string[] = [];
      for (const schedule of plan.start) {
        const source = await options.store.getRun(schedule.sourceRunId);
        // The source run is gone: wait a full interval rather than retrying every tick.
        await options.store.saveDriftSchedule({ ...schedule, nextAt: nextRunAt(schedule, now) });
        if (!source) {
          log(`[drift] schedule ${schedule.id}: its benchmark run was deleted.`);
          continue;
        }
        const run = await options.engine.createRun({
          suiteId: source.suiteId,
          config: { ...source.config, budgetUsd: usdFromPico(schedule.budgetPico) },
        });
        await options.store.saveDriftRun({ scheduleId: schedule.id, runId: run.id, startedAt: now, budgetPico: schedule.budgetPico });
        drive(schedule.id, run.id);
        started.push(run.id);
      }
      for (const entry of plan.held) log(`[drift] schedule ${entry.schedule.id} waits: ${entry.reason}`);
      return { started, held: plan.held.map((entry) => entry.schedule.id) };
    },
    async idle() {
      while (driving.size) await Promise.all([...driving.values()]);
    },
  };
}
