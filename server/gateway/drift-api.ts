import { Hono } from "hono";
import { driftScheduleInputSchema, type DriftState } from "../../src/lib/api/schemas";
import type { BenchStore } from "../bench/core/storage";
import type { BenchRun } from "../bench/core/schemas";
import { driftReport, reservedToday, type DriftReport, type DriftSchedule } from "../bench/drift";
import type { DriftRunner } from "../bench/drift-runner";
import type { Clock } from "../core/clock";
import { GatewayError } from "../core/errors";
import { picoFromUsd, usdFromPico, type PriceLookup, type TokenPricing } from "../core/money";

type Store = Pick<BenchStore, "getRun" | "listRunItems" | "listTasks" | "saveDriftSchedule" | "listDriftSchedules" | "deleteDriftSchedule" | "listDriftRuns">;

export interface DriftApiDeps {
  store: Store;
  clock: Clock;
  probes: { enabled: boolean; dailyBudgetUsd: number; includePaid: boolean };
  /** Present only on the local gateway. */
  runner?: DriftRunner;
  pricing?: PriceLookup;
}

const LOCAL_ONLY = "Scheduled re-runs run on the local gateway. Start it with pnpm dev:local, or reach it through a tunnel.";
const PROBES_OFF = "Scheduled re-runs are probes and are off. Set PROBE_ENABLED=true and PROBE_DAILY_BUDGET_USD on the local gateway.";

/** A run's candidates that may cost money: priced, unpriced or a router. */
function paidCandidates(run: BenchRun, pricing: DriftApiDeps["pricing"]): string[] {
  return run.config.candidates.flatMap((candidate) => {
    if (candidate.kind !== "model") return [candidate.routerId];
    const price = pricing?.(candidate.modelId, run.config.pinProvider ? candidate.providerId : undefined);
    const free = price && price.promptPico === 0 && price.completionPico === 0 && !price.requestPico;
    return free ? [] : [candidate.modelId];
  });
}

const keyOf = (candidate: BenchRun["config"]["candidates"][number]) =>
  candidate.kind === "model" ? `model:${candidate.modelId}` : `router:${candidate.routerId}`;

export function createDriftApi(deps: DriftApiDeps): Hono {
  const app = new Hono();

  /** The newest re-run against the finished run before it (the source counts as the first). */
  const latestReport = async (schedule: DriftSchedule): Promise<{ runIds: string[]; latest: DriftReport | null }> => {
    const runIds = (await deps.store.listDriftRuns(schedule.id)).map((run) => run.runId);
    const completed: BenchRun[] = [];
    for (const id of [schedule.sourceRunId, ...runIds]) {
      const run = await deps.store.getRun(id);
      if (run?.status === "completed") completed.push(run);
    }
    const [before, after] = completed.slice(-2);
    if (!before || !after) return { runIds, latest: null };
    return {
      runIds,
      latest: driftReport({
        beforeRunId: before.id,
        afterRunId: after.id,
        before: await deps.store.listRunItems(before.id),
        after: await deps.store.listRunItems(after.id),
        tasks: await deps.store.listTasks(after.suiteId),
        candidateKeys: after.config.candidates.map(keyOf),
      }),
    };
  };

  app.get("/admin/api/bench/drift", async (c) => {
    const available = Boolean(deps.runner);
    const enabled = available && deps.probes.enabled && deps.probes.dailyBudgetUsd > 0;
    const schedules = available ? await deps.store.listDriftSchedules() : [];
    const freeOnly = deps.probes.includePaid ? "" : " and use free models only";
    const state: DriftState = {
      available,
      enabled,
      dailyBudgetUsd: deps.probes.dailyBudgetUsd,
      reservedTodayUsd: available ? usdFromPico(reservedToday(await deps.store.listDriftRuns(), deps.clock.now())) : 0,
      includePaid: deps.probes.includePaid,
      note: !available ? LOCAL_ONLY : !enabled ? PROBES_OFF : `Re-runs share a daily budget of $${deps.probes.dailyBudgetUsd.toFixed(2)}${freeOnly}.`,
      schedules: await Promise.all(schedules.map(async (schedule) => ({
        id: schedule.id,
        sourceRunId: schedule.sourceRunId,
        everyHours: schedule.everyHours,
        budgetUsd: usdFromPico(schedule.budgetPico),
        nextAt: schedule.nextAt,
        ...(await latestReport(schedule)),
      }))),
    };
    return c.json(state);
  });

  app.post("/admin/api/bench/drift", async (c) => {
    if (!deps.runner) throw new GatewayError("not_configured", LOCAL_ONLY, 503);
    if (!deps.probes.enabled || deps.probes.dailyBudgetUsd <= 0) throw new GatewayError("not_configured", PROBES_OFF, 503);
    const parsed = driftScheduleInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw GatewayError.badRequest(issue?.message ?? "Invalid request.", issue?.path.join("."));
    }
    const input = parsed.data;
    if (input.budgetUsd > deps.probes.dailyBudgetUsd) {
      throw GatewayError.badRequest(`Each re-run's limit must fit in the daily budget of $${deps.probes.dailyBudgetUsd.toFixed(2)}.`, "budgetUsd");
    }
    const source = await deps.store.getRun(input.sourceRunId);
    if (!source) throw GatewayError.notFound("No benchmark run with that id.");
    if (source.status !== "completed") throw GatewayError.badRequest("Schedule re-runs of a finished benchmark.", "sourceRunId");
    const paid = deps.probes.includePaid ? [] : paidCandidates(source, deps.pricing);
    if (paid.length) {
      throw GatewayError.badRequest(
        `Re-runs use free models only, and ${paid.join(", ")} may cost money. Set PROBE_INCLUDE_PAID=true to allow it.`,
        "sourceRunId",
      );
    }
    const now = deps.clock.now();
    const schedule: DriftSchedule = {
      id: crypto.randomUUID(),
      createdAt: now,
      sourceRunId: source.id,
      everyHours: input.everyHours,
      budgetPico: picoFromUsd(input.budgetUsd),
      nextAt: now + input.everyHours * 60 * 60 * 1000,
    };
    await deps.store.saveDriftSchedule(schedule);
    return c.json({ id: schedule.id, nextAt: schedule.nextAt }, 201);
  });

  app.delete("/admin/api/bench/drift/:id", async (c) => {
    if (!deps.runner) throw new GatewayError("not_configured", LOCAL_ONLY, 503);
    if (!(await deps.store.deleteDriftSchedule(c.req.param("id")))) throw GatewayError.notFound("No schedule with that id.");
    return c.json({ ok: true });
  });

  return app;
}
