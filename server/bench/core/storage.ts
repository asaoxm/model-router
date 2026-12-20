import type { PreferenceLabel } from "../../labels/labels";
import type { PromptVersion } from "../../../src/lib/api/schemas";
import type { WinnerRule } from "../winner-rules";
import type { DriftRun, DriftSchedule } from "../drift";
import type { RequestLogStore } from "../../gateway/request-log";
import type { BenchItem, BenchRun, BenchSuite, BenchTask, ItemState, RunManifest } from "./schemas";

export interface ItemFilter {
  /** Only items with score < 1. */
  wrong?: boolean;
  /** Only items with an error. */
  errors?: boolean;
  state?: ItemState;
  candidateKey?: string;
}

export interface ClaimOptions {
  runId: string;
  limit: number;
  leaseMs: number;
  now: number;
}

export interface ItemResult {
  state: "done" | "failed";
  output: string | null;
  score: number | null;
  scoreDetail: unknown;
  finishReason: string | null;
  endpointId: string | null;
  providerServed: string | null;
  servedModel: string | null;
  ttfbMs: number | null;
  totalMs: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  costPico: number;
  judgeCostPico: number;
  error: string | null;
  requestLogId: string | null;
}

/** Bench storage port. SQLite, D1 and memory implement this same surface. */
export interface BenchStore extends RequestLogStore {
  insertSuite(suite: BenchSuite, tasks: readonly BenchTask[]): Promise<void>;
  getSuite(id: string): Promise<BenchSuite | null>;
  listSuites(): Promise<BenchSuite[]>;
  deleteSuite(id: string): Promise<boolean>;
  listTasks(suiteId: string): Promise<BenchTask[]>;

  createRun(run: BenchRun): Promise<BenchRun>;
  getRun(id: string): Promise<BenchRun | null>;
  listRuns(): Promise<BenchRun[]>;
  updateRun(
    id: string,
    patch: Partial<Pick<BenchRun, "status" | "manifest" | "summary" | "spendPico" | "stoppedAtBudget" | "startedAt" | "finishedAt" | "error">>,
  ): Promise<void>;
  deleteRun(id: string): Promise<boolean>;
  /** Atomically hold funds before a potentially billable provider call. */
  reserveSpend(id: string, maximum: number, limit: number): Promise<boolean>;
  /** Replace a hold with confirmed usage. Uncertain calls keep their hold. */
  settleSpend(id: string, reserved: number, actual: number): Promise<void>;

  /** Idempotent on (runId, taskId, candidateKey, repeatIdx). Returns inserted count. */
  createItems(items: readonly BenchItem[]): Promise<number>;
  /** Atomically lease up to `limit` pending items, returning them. */
  claimItems(options: ClaimOptions): Promise<BenchItem[]>;
  /** Return expired leases to pending. */
  releaseExpiredLeases(runId: string, now: number): Promise<number>;
  completeItem(id: string, result: ItemResult): Promise<void>;
  /** Return a failed item to pending for a retry, incrementing attempts. */
  requeueItem(id: string, error: string): Promise<void>;
  skipPending(runId: string): Promise<number>;
  skipItem(id: string): Promise<void>;
  getItem(id: string): Promise<BenchItem | null>;
  listItems(runId: string, filter: ItemFilter, cursor: string | null, limit: number): Promise<{ items: BenchItem[]; nextCursor: string | null }>;
  countItems(runId: string): Promise<Record<ItemState, number>>;
  listRunItems(runId: string): Promise<BenchItem[]>;
  saveJudgment(judgment: BenchJudgment): Promise<void>;
  /** Judgments already recorded for a run, so a resume never grades twice. */
  listJudgments(runId: string): Promise<BenchJudgment[]>;

  /** Insert or replace a Compare top 3 pick. See decision 0024. */
  saveLabel(label: PreferenceLabel): Promise<void>;
  deleteLabel(id: string): Promise<boolean>;
  /** Newest first. */
  listLabels(limit?: number): Promise<PreferenceLabel[]>;

  /** Saved prompt versions (decision 0034). Saved only when the user asks. */
  savePromptVersions(versions: readonly PromptVersion[]): Promise<void>;
  /** Newest first. */
  listPromptVersions(limit?: number): Promise<PromptVersion[]>;
  deletePromptVersion(id: string): Promise<boolean>;

  /** Routing rules from benchmark winners (decision 0035). */
  saveWinnerRule(rule: WinnerRule): Promise<void>;
  /** Newest first. */
  listWinnerRules(): Promise<WinnerRule[]>;
  deleteWinnerRule(id: string): Promise<boolean>;

  /** Drift re-run schedules (decision 0035). Saving an existing id replaces it. */
  saveDriftSchedule(schedule: DriftSchedule): Promise<void>;
  listDriftSchedules(): Promise<DriftSchedule[]>;
  /** Also forgets the schedule's re-runs; the runs themselves stay. */
  deleteDriftSchedule(id: string): Promise<boolean>;
  saveDriftRun(run: DriftRun): Promise<void>;
  /** Oldest first. */
  listDriftRuns(scheduleId?: string): Promise<DriftRun[]>;
}

export interface BenchJudgment {
  id: string;
  runId: string;
  itemId: string;
  rubricId: string;
  judgeModel: string;
  passed: boolean;
  score: number;
  rationale: string;
  costPico: number;
  createdAt: number;
}

export type { RunManifest };
