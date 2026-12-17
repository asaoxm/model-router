import type { Clock } from "../../core/clock";
import { picoFromUsd, type TokenPricing } from "../../core/money";
import { hashValue } from "../../core/rng";
import { GatewayError } from "../../core/errors";
import { buildRunSummary, type RunSummary } from "../stats/summary";
import { judgeRunPairs, pairwiseJudgment, pairwiseVerdicts, type PairwiseJudgeFn } from "../pairwise";
import { scoreOutput, type JudgeScore, type ScorerDeps } from "../scorers";
import { DEFAULT_ENERGY_TABLE, type EnergyTable } from "../stats/energy";
import { estimateRun } from "./estimate";
import { runBudget, type ReserveSpend } from "./budget";
import { buildRoutingReport, type RoutingReport } from "../stats/report";
import type { BenchStore, ItemResult } from "../core/storage";
import {
  createRunItems,
  buildRun,
  sampleTasks,
} from "../core/factory";
import type {
  BenchItem,
  BenchMessage,
  BenchRun,
  BenchTask,
  Candidate,
  RunConfig,
  RunManifest,
} from "../core/schemas";
import { SCORER_VERSION } from "../scorers/normalize";

export interface ExecResult {
  output: string;
  finishReason: string;
  servedModel: string;
  endpointId?: string;
  providerServed?: string;
  ttfbMs: number;
  totalMs: number;
  tokensIn: number;
  tokensOut: number;
  costPico: number;
  requestLogId?: string;
  error?: { code: string; message: string; retryable?: boolean; retryAfterMs?: number };
}

/** The engine's only effectful execution port. The gateway's execute() plugs in here. */
export interface BenchExecutor {
  /** Real provider executors reserve each billable attempt before sending it. */
  reservesSpend?: true;
  execute(request: {
    benchItemId: string;
    candidate: Candidate;
    messages: BenchMessage[];
    maxTokens: number;
    temperature: number;
    /** Pin to one provider and disable fallbacks for a fair comparison. */
    pinProvider: boolean;
    providerId?: string;
    repeatIdx: number;
    reserveSpend?: ReserveSpend;
    /**
     * A proven upper bound on prompt tokens, for callers that know a tighter one.
     * The gateway executor always bounds the hold by the messages' UTF-8 bytes
     * plus framing, and by the context window.
     */
    promptTokenBound?: number;
    /** Ask local models to answer without thinking. Ignored for cloud models. */
    disableLocalThinking?: boolean;
  }): Promise<ExecResult>;
}

export interface EngineVersions {
  catalogVersion: string;
  gatewayVersion: string;
  policyVersion: string | null;
}

export interface EngineOptions {
  store: BenchStore;
  clock: Clock;
  executor: BenchExecutor;
  versions: EngineVersions;
  /** Scoring, including code-exec effects. A run's judge is supplied separately. */
  scoring?: ScorerDeps;
  /** Grades one output with the run's configured judge model. */
  judge?: (task: BenchTask, output: string, judgeModel: string, reserveSpend?: ReserveSpend) => Promise<JudgeScore>;
  /** Compares two answers head to head (both presentation orders). */
  pairwiseJudge?: PairwiseJudgeFn;
  /** Verdicts per finalize call. 20 tasks = 40 grader calls, under 50. */
  pairwiseJudgeTasks?: number;
  /** Model id to catalog size class, used for the energy estimate. */
  sizeClassForModel?: (modelId: string) => string | undefined;
  energyTable?: EnergyTable;
  /** Max items per step. Workers Free: keep at or below 20. */
  stepItems?: number;
  concurrency?: number;
  perProviderConcurrency?: number;
  leaseMs?: number;
  maxAttempts?: number;
  outputLimitBytes?: number;
  /** Injected so tests don't wait. */
  delay?: (ms: number) => Promise<void>;
  tokensPerSecond?: number;
  overheadMsPerItem?: number;
}

export interface StepResult {
  executed: number;
  status: BenchRun["status"];
  done: boolean;
  /**
   * All work is finished but the summary is not computed yet. A request handler
   * must not run the bootstrap resampling; call `finalize` (or let the driver
   * send a finalize message) instead.
   */
  needsFinalize: boolean;
  spendPico: number;
  stoppedAtBudget: boolean;
}

const defaultDelay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Benchmark engine. Portable: no node:*, no HTTP, no direct provider calls.
 * A step leases items atomically, so a crashed step can safely repeat.
 */
export class BenchEngine {
  constructor(private readonly options: EngineOptions) {}

  async createRun(input: { suiteId: string; config: RunConfig }): Promise<BenchRun> {
    const suite = await this.options.store.getSuite(input.suiteId);
    if (!suite) throw new Error("Task set not found.");
    const run = buildRun({ suite, config: input.config, now: this.options.clock.now(), status: "ready" });
    await this.options.store.createRun(run);
    return run;
  }

  async start(runId: string): Promise<BenchRun> {
    const run = await this.requireRun(runId);
    if (run.status !== "ready" && run.status !== "paused") throw new Error(`Cannot start a ${run.status} run.`);

    const tasks = sampleTasks(
      await this.options.store.listTasks(run.suiteId),
      run.config.taskLimit,
      run.config.sampleSeed,
    );
    if (tasks.length === 0) throw new Error("This task set is empty.");

    await this.options.store.createItems(createRunItems(run, tasks, run.config.candidates));
    const now = this.options.clock.now();
    await this.options.store.updateRun(runId, {
      status: "running",
      startedAt: run.startedAt ?? now,
      manifest: this.buildManifest(run, tasks),
    });
    return (await this.options.store.getRun(runId))!;
  }

  async runStep(runId: string): Promise<StepResult> {
    const run = await this.requireRun(runId);
    if (run.status !== "running") {
      return {
        executed: 0,
        status: run.status,
        done: run.status === "completed",
        needsFinalize: run.status === "finalizing",
        spendPico: run.spendPico,
        stoppedAtBudget: run.stoppedAtBudget,
      };
    }

    const now = this.options.clock.now();
    await this.options.store.releaseExpiredLeases(runId, now);
    const claimed = await this.options.store.claimItems({
      runId,
      limit: this.options.stepItems ?? 20,
      leaseMs: this.options.leaseMs ?? 60_000,
      now,
    });

    if (claimed.length === 0) return this.finishIfIdle(run);

    const tasks = new Map((await this.options.store.listTasks(run.suiteId)).map((task) => [task.id, task]));
    let executed = 0;
    let budgetStopped = false;
    const reserveSpend = runBudget(this.options.store, run, () => { budgetStopped = true; });
    const queue = [...claimed];
    const providerActive = new Map<string, number>();

    const takeNext = (): BenchItem | null => {
      const perProvider = this.options.perProviderConcurrency ?? run.config.perProviderConcurrency;
      const index = queue.findIndex((item) => (providerActive.get(providerOf(item)) ?? 0) < perProvider);
      return index === -1 ? null : queue.splice(index, 1)[0]!;
    };

    const worker = async () => {
      for (;;) {
        const item = takeNext();
        if (!item) {
          if (queue.length === 0) return;
          // Every remaining item's provider is at its cap; yield and retry.
          await (this.options.delay ?? defaultDelay)(1);
          continue;
        }
        const provider = providerOf(item);
        providerActive.set(provider, (providerActive.get(provider) ?? 0) + 1);
        try {
          const task = tasks.get(item.taskId);
          if (!task) {
            await this.options.store.completeItem(item.id, failedResult("The task was deleted."));
            continue;
          }
          const outcome = await this.executeItem(run, item, task, reserveSpend);
          if (outcome.requeued) continue;
          if (outcome.unaffordable || (!this.options.executor.reservesSpend &&
              !(await reserveSpend(outcome.result.costPico + outcome.result.judgeCostPico)))) {
            await this.options.store.skipItem(item.id);
            continue;
          }
          await this.options.store.completeItem(item.id, outcome.result);
          executed++;
        } catch (error) {
          await this.options.store.completeItem(item.id, failedResult((error as Error).message));
        } finally {
          providerActive.set(provider, Math.max(0, (providerActive.get(provider) ?? 1) - 1));
        }
      }
    };

    const workers = Math.min(
      Math.max(1, this.options.concurrency ?? run.config.concurrency),
      Math.max(1, queue.length),
    );
    await Promise.all(Array.from({ length: workers }, () => worker()));

    if (budgetStopped) await this.options.store.updateRun(runId, { stoppedAtBudget: true });

    const updated = await this.requireRun(runId);
    const finished = await this.finishIfIdle(updated);
    return { ...finished, executed };
  }

  /**
   * Compute and cache the summary once all work is finished. Kept out of
   * `runStep` because the 2,000-resample bootstrap is too heavy for a request
   * handler (and for a Workers invocation budget). Idempotent.
   */
  async finalize(runId: string): Promise<BenchRun> {
    const run = await this.requireRun(runId);
    if (run.status === "completed") return run;
    if (run.status !== "finalizing") throw new Error(`Cannot finalize a ${run.status} run.`);
    const summary = await this.summarize(run.id, {
      spendPico: run.spendPico,
      stoppedAtBudget: run.stoppedAtBudget,
    });
    let spendPico = run.spendPico;
    let stoppedAtBudget = run.stoppedAtBudget;
    const reserveSpend = runBudget(this.options.store, run, () => { stoppedAtBudget = true; });

    // Head-to-head runs judge once, here: finalization is already off the
    // request path, and caching the verdicts keeps reads model-free.
    if (run.config.mode === "pairwise" && run.config.judge && this.options.pairwiseJudge) {
      try {
        const judgeModel = run.config.judge.model;
        const result = await judgeRunPairs({
          config: run.config,
          items: await this.options.store.listRunItems(run.id),
          tasks: await this.options.store.listTasks(run.suiteId),
          judge: async (input) => {
            const verdict = await this.options.pairwiseJudge!(input);
            if (!this.options.executor.reservesSpend && !(await reserveSpend(verdict.costPico))) {
              throw new GatewayError("budget_exhausted", "The remaining budget cannot cover this verdict.", 402);
            }
            return verdict;
          },
          reserveSpend,
          // Verdicts already written are skipped, so a chunked finalize resumes.
          existing: pairwiseVerdicts(await this.options.store.listJudgments(run.id)),
          maxTasks: this.options.pairwiseJudgeTasks ?? 20,
          // Judging happens after the cap stopped the run, so give it only what
          // is left; an unaffordable verdict is skipped, not charged anyway.
          maxCostPico: Math.max(0, picoFromUsd(run.config.budgetUsd) - run.spendPico),
        });

        for (const verdict of result.verdicts) {
          try {
            await this.options.store.saveJudgment(
              pairwiseJudgment(run.id, verdict, judgeModel, this.options.clock.now()),
            );
          } catch {
            // A duplicate verdict (a retried chunk) must not fail finalization.
          }
        }

        summary.pairwise = result.summary;
        spendPico = (await this.requireRun(runId)).spendPico;
        if (spendPico >= picoFromUsd(run.config.budgetUsd)) stoppedAtBudget = true;
        summary.spendPico = spendPico;
        summary.stoppedAtBudget = stoppedAtBudget;

        if (result.pending > 0) {
          // More verdicts than one invocation may ask for: stay finalizing and
          // let the driver send the next chunk.
          await this.options.store.updateRun(run.id, { stoppedAtBudget });
          return (await this.options.store.getRun(runId))!;
        }
      } catch {
        // Judging failed outright; the scored summary is still worth keeping.
      }
    }

    await this.options.store.updateRun(run.id, {
      status: "completed",
      finishedAt: this.options.clock.now(),
      stoppedAtBudget,
      summary,
      manifest: await this.mergeManifest(run),
    });
    return (await this.options.store.getRun(runId))!;
  }

  async pause(runId: string): Promise<BenchRun> {
    const run = await this.requireRun(runId);
    if (run.status !== "running" && run.status !== "ready") throw new Error(`Cannot pause a ${run.status} run.`);
    await this.options.store.updateRun(runId, { status: "paused" });
    return (await this.requireRun(runId))!;
  }

  async resume(runId: string): Promise<BenchRun> {
    const run = await this.requireRun(runId);
    if (run.status !== "paused") throw new Error(`Cannot resume a ${run.status} run.`);
    await this.options.store.updateRun(runId, { status: "running" });
    return (await this.requireRun(runId))!;
  }

  /** Cancel stops new work. Leased items are allowed to finish; the rest are skipped. */
  async cancel(runId: string): Promise<BenchRun> {
    const run = await this.requireRun(runId);
    if (run.status === "completed" || run.status === "cancelled") return run;
    await this.options.store.skipPending(runId);
    await this.options.store.updateRun(runId, {
      status: "cancelled",
      finishedAt: this.options.clock.now(),
      summary: await this.summarize(runId, { stoppedAtBudget: run.stoppedAtBudget }),
    });
    return (await this.requireRun(runId))!;
  }

  async clone(runId: string): Promise<BenchRun> {
    const run = await this.requireRun(runId);
    const suite = await this.options.store.getSuite(run.suiteId);
    if (!suite) throw new Error("Task set not found.");
    const clone = buildRun({ suite, config: run.config, now: this.options.clock.now(), status: "ready" });
    await this.options.store.createRun(clone);
    return clone;
  }

  async estimate(runId: string, pricing: (modelId: string) => TokenPricing | null): Promise<{
    tasks: number;
    items: number;
    estimatedUsd: number;
    estimatedMinutes: number;
    caveats: string[];
    unpricedCandidates: string[];
  }> {
    const run = await this.requireRun(runId);
    return estimateRun({
      tasks: await this.options.store.listTasks(run.suiteId),
      config: run.config,
      pricing,
      judgePricing: run.config.judge ? pricing(run.config.judge.model) : undefined,
      tokenEstimate: (messages) => messages.reduce((sum, message) => sum + Math.ceil(message.content.length / 4), 0) + 16,
      tokensPerSecond: this.options.tokensPerSecond,
      overheadMsPerItem: this.options.overheadMsPerItem,
    });
  }

  async report(runId: string, routerKey: string, baselineKey: string, sizeClassByModel?: Record<string, string>): Promise<RoutingReport | null> {
    const run = await this.requireRun(runId);
    return buildRoutingReport({
      items: await this.options.store.listRunItems(runId),
      tasks: await this.options.store.listTasks(run.suiteId),
      routerKey,
      baselineKey,
      sizeClassByModel: sizeClassByModel ?? (await this.sizeClassMap(await this.options.store.listRunItems(runId))),
      energyTable: this.energy,
    });
  }

  /** The catalog size classes the run needs, keyed by model id. */
  private async sizeClassMap(items: readonly BenchItem[]): Promise<Record<string, string>> {
    const lookup = this.options.sizeClassForModel;
    if (!lookup) return {};
    const map: Record<string, string> = {};
    for (const item of items) {
      const model = item.servedModel ?? (item.candidate.kind === "model" ? item.candidate.modelId : undefined);
      if (!model || map[model]) continue;
      const sizeClass = lookup(model);
      if (sizeClass) map[model] = sizeClass;
    }
    return map;
  }

  private get energy(): EnergyTable {
    return this.options.energyTable ?? DEFAULT_ENERGY_TABLE;
  }

  private async executeItem(
    run: BenchRun,
    item: BenchItem,
    task: BenchTask,
    reserveSpend: ReserveSpend,
  ): Promise<{ result: ItemResult; requeued: boolean; unaffordable?: boolean }> {
    const pinProvider = run.config.pinProvider && item.candidate.kind === "model";
    const exec = await this.options.executor.execute({
      benchItemId: item.id,
      candidate: item.candidate,
      messages: task.messages,
      maxTokens: run.config.maxTokens,
      temperature: run.config.temperature,
      pinProvider,
      ...(item.candidate.kind === "model" && item.candidate.providerId ? { providerId: item.candidate.providerId } : {}),
      repeatIdx: item.repeatIdx,
      reserveSpend,
      disableLocalThinking: run.config.localThinking === "off",
    });

    if (exec.error) {
      if (exec.error.code === "budget_exhausted") {
        return { result: failedResult(exec.error.message), requeued: false, unaffordable: true };
      }
      const retryable = exec.error.retryable === true && item.attempts < (this.options.maxAttempts ?? 3);
      if (retryable) {
        if (exec.error.retryAfterMs) await (this.options.delay ?? defaultDelay)(exec.error.retryAfterMs);
        await this.options.store.requeueItem(item.id, exec.error.message);
        return { result: failedResult(exec.error.message), requeued: true };
      }
      return { result: { ...failedResult(exec.error.message), costPico: exec.costPico }, requeued: false };
    }

    const limit = this.options.outputLimitBytes ?? 32_768;
    const output = exec.output.length > limit ? exec.output.slice(0, limit) : exec.output;
    const judgeModel = run.config.judge?.model;
    const scoring: ScorerDeps =
      judgeModel && this.options.judge
        ? {
            ...this.options.scoring,
            judge: (scoringTask, scoringOutput) => this.options.judge!(scoringTask, scoringOutput, judgeModel, reserveSpend),
          }
        : this.options.scoring ?? {};
    let scored: Awaited<ReturnType<typeof scoreOutput>>;
    try {
      scored = await scoreOutput(task.scorer, task, output, scoring);
    } catch (error) {
      if (!(error instanceof GatewayError) || error.code !== "budget_exhausted") throw error;
      return { result: { ...failedResult(error.message), costPico: exec.costPico }, requeued: false };
    }
    const judgeCostPico = Number((scored.detail as { costPico?: unknown }).costPico ?? 0) || 0;
    await this.recordJudgment(run, item, scored.detail, judgeCostPico);
    return {
      requeued: false,
      result: {
        state: "done",
        output,
        score: scored.score,
        scoreDetail: scored.detail,
        finishReason: exec.finishReason,
        endpointId: exec.endpointId ?? null,
        providerServed: exec.providerServed ?? null,
        servedModel: exec.servedModel,
        ttfbMs: exec.ttfbMs,
        totalMs: exec.totalMs,
        tokensIn: exec.tokensIn,
        tokensOut: exec.tokensOut,
        costPico: exec.costPico,
        judgeCostPico,
        error: null,
        requestLogId: exec.requestLogId ?? null,
      },
    };
  }

  /**
   * No work is claimable. Mark the run finalizing so a separate call computes
   * the summary; this keeps step latency flat as a run grows.
   */
  private async finishIfIdle(run: BenchRun): Promise<StepResult> {
    const counts = await this.options.store.countItems(run.id);
    const remaining = counts.pending + counts.leased;
    const spend = run.spendPico;
    if (remaining > 0) {
      return {
        executed: 0,
        status: run.status,
        done: false,
        needsFinalize: false,
        spendPico: spend,
        stoppedAtBudget: run.stoppedAtBudget,
      };
    }
    if (run.status !== "running") return {
      executed: 0, status: run.status, done: run.status === "completed",
      needsFinalize: run.status === "finalizing", spendPico: spend, stoppedAtBudget: run.stoppedAtBudget,
    };
    await this.options.store.updateRun(run.id, { status: "finalizing" });
    return {
      executed: 0,
      status: "finalizing",
      done: false,
      needsFinalize: true,
      spendPico: spend,
      stoppedAtBudget: run.stoppedAtBudget,
    };
  }

  private async summarize(
    runId: string,
    overrides: { spendPico?: number; stoppedAtBudget?: boolean } = {},
  ): Promise<RunSummary> {
    const run = await this.requireRun(runId);
    const items = await this.options.store.listRunItems(runId);
    return buildRunSummary({
      items,
      tasks: await this.options.store.listTasks(run.suiteId),
      candidates: run.config.candidates,
      seed: run.config.sampleSeed,
      ...(overrides.spendPico !== undefined ? { spendPico: overrides.spendPico } : {}),
      stoppedAtBudget: overrides.stoppedAtBudget ?? run.stoppedAtBudget,
      sizeClassByModel: await this.sizeClassMap(items),
      energyTable: this.energy,
    });
  }

  /** Persist the grader's rationale when a judge actually ran. Best effort. */
  private async recordJudgment(
    run: BenchRun,
    item: BenchItem,
    detail: unknown,
    costPico: number,
  ): Promise<void> {
    if (!detail || typeof detail !== "object") return;
    const record = detail as Record<string, unknown>;
    if (record.scorer !== "judge" || typeof record.rationale !== "string") return;
    try {
      await this.options.store.saveJudgment({
        id: `${item.id}:judge`,
        runId: run.id,
        itemId: item.id,
        rubricId: typeof record.rubricId === "string" ? record.rubricId : "correctness",
        judgeModel: typeof record.judgeModel === "string" ? record.judgeModel : "unknown",
        passed: Number(record.rawScore ?? 0) >= 4,
        score: Number(record.rawScore ?? 0),
        rationale: record.rationale,
        costPico,
        createdAt: this.options.clock.now(),
      });
    } catch {
      // A duplicate judgment (a re-run of the same item) is not a run failure.
    }
  }

  private buildManifest(run: BenchRun, tasks: readonly BenchTask[]): RunManifest {
    return {
      catalogVersion: this.options.versions.catalogVersion,
      gatewayVersion: this.options.versions.gatewayVersion,
      policyVersion: this.options.versions.policyVersion,
      suiteHash: hashValue(tasks.map((task) => ({ messages: task.messages, scorer: task.scorer, expected: task.expected }))),
      configHash: hashValue(run.config),
      startedAt: this.options.clock.now(),
      endpointsServed: {},
      energyTableVersion: this.energy.version,
      scorerVersion: SCORER_VERSION,
    };
  }

  private async mergeManifest(run: BenchRun): Promise<RunManifest> {
    const base: RunManifest = run.manifest ?? {
      catalogVersion: this.options.versions.catalogVersion,
      gatewayVersion: this.options.versions.gatewayVersion,
      policyVersion: this.options.versions.policyVersion,
      suiteHash: "",
      configHash: hashValue(run.config),
      startedAt: this.options.clock.now(),
      endpointsServed: {},
      energyTableVersion: this.energy.version,
      scorerVersion: SCORER_VERSION,
    };
    const endpointsServed: Record<string, string[]> = { ...base.endpointsServed };
    for (const item of await this.options.store.listRunItems(run.id)) {
      const endpoint = item.endpointId ?? item.providerServed;
      if (!endpoint) continue;
      const bucket = new Set(endpointsServed[item.candidateKey] ?? []);
      bucket.add(endpoint);
      endpointsServed[item.candidateKey] = [...bucket].sort();
    }
    return { ...base, endpointsServed };
  }

  private async requireRun(runId: string): Promise<BenchRun> {
    const run = await this.options.store.getRun(runId);
    if (!run) throw new Error(`Unknown benchmark ${runId}.`);
    return run;
  }

}

function providerOf(item: BenchItem): string {
  return item.candidate.kind === "model" ? (item.candidate.providerId ?? item.candidate.modelId) : "router";
}

function failedResult(message: string): ItemResult {
  return {
    state: "failed",
    output: null,
    score: null,
    scoreDetail: null,
    finishReason: null,
    endpointId: null,
    providerServed: null,
    servedModel: null,
    ttfbMs: null,
    totalMs: null,
    tokensIn: null,
    tokensOut: null,
    costPico: 0,
    judgeCostPico: 0,
    error: message,
    requestLogId: null,
  };
}
