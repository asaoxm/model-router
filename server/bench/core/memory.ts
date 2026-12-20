import type { PreferenceLabel } from "../../labels/labels";
import type { PromptVersion } from "../../../src/lib/api/schemas";
import type { WinnerRule } from "../winner-rules";
import type { DriftRun, DriftSchedule } from "../drift";
import type { AccessKey, RequestLog } from "../../../src/lib/api/schemas";
import type { RequestLogStore } from "../../gateway/request-log";
import { MemoryAdminData } from "../../gateway/key-store";
import type { BenchItem, BenchRun, BenchSuite, BenchTask, ItemState } from "./schemas";
import type { BenchJudgment, BenchStore, ClaimOptions, ItemFilter, ItemResult } from "./storage";

const clone = <T>(value: T): T => structuredClone(value);

/**
 * In-memory BenchStore. Used by tests, the CLI's dry runs, and the zero-setup
 * local mode. The SQL store implements the same contract for SQLite and D1.
 */
export class MemoryBenchStore implements BenchStore {
  private readonly suites = new Map<string, BenchSuite>();
  private readonly tasks = new Map<string, BenchTask[]>();
  private readonly runs = new Map<string, BenchRun>();
  private readonly items = new Map<string, BenchItem>();
  private readonly itemOrder = new Map<string, string[]>();
  private readonly judgments: BenchJudgment[] = [];
  private readonly labels = new Map<string, PreferenceLabel>();
  private readonly promptVersions = new Map<string, PromptVersion>();
  private readonly winnerRules = new Map<string, WinnerRule>();
  private readonly driftSchedules = new Map<string, DriftSchedule>();
  private driftRuns: DriftRun[] = [];
  private readonly requestLog = new MemoryAdminData();

  async insertSuite(suite: BenchSuite, tasks: readonly BenchTask[]): Promise<void> {
    if (this.suites.has(suite.id)) throw new Error(`Suite ${suite.id} already exists.`);
    if (tasks.length !== suite.taskCount) throw new Error("taskCount does not match the task list.");
    this.suites.set(suite.id, clone(suite));
    this.tasks.set(suite.id, tasks.map(clone));
  }

  async getSuite(id: string): Promise<BenchSuite | null> {
    const suite = this.suites.get(id);
    return suite ? clone(suite) : null;
  }

  async listSuites(): Promise<BenchSuite[]> {
    return [...this.suites.values()].sort((a, b) => b.createdAt - a.createdAt).map(clone);
  }

  async deleteSuite(id: string): Promise<boolean> {
    this.tasks.delete(id);
    return this.suites.delete(id);
  }

  async listTasks(suiteId: string): Promise<BenchTask[]> {
    return (this.tasks.get(suiteId) ?? []).map(clone);
  }

  async createRun(run: BenchRun): Promise<BenchRun> {
    this.runs.set(run.id, clone(run));
    this.itemOrder.set(run.id, this.itemOrder.get(run.id) ?? []);
    return clone(run);
  }

  async getRun(id: string): Promise<BenchRun | null> {
    const run = this.runs.get(id);
    return run ? clone(run) : null;
  }

  async listRuns(): Promise<BenchRun[]> {
    return [...this.runs.values()].sort((a, b) => b.createdAt - a.createdAt).map(clone);
  }

  async updateRun(id: string, patch: Parameters<BenchStore["updateRun"]>[1]): Promise<void> {
    const run = this.runs.get(id);
    if (!run) throw new Error(`Unknown run ${id}.`);
    this.runs.set(id, { ...run, ...clone(patch) });
  }

  async deleteRun(id: string): Promise<boolean> {
    for (const itemId of this.itemOrder.get(id) ?? []) this.items.delete(itemId);
    this.itemOrder.delete(id);
    return this.runs.delete(id);
  }

  async reserveSpend(id: string, maximum: number, limit: number): Promise<boolean> {
    const run = this.runs.get(id);
    if (!run || !["running", "finalizing", "paused"].includes(run.status) || run.spendPico > limit - maximum) return false;
    run.spendPico += maximum;
    return true;
  }

  async settleSpend(id: string, reserved: number, actual: number): Promise<void> {
    const run = this.runs.get(id);
    if (run) run.spendPico += actual - reserved;
  }

  async createItems(items: readonly BenchItem[]): Promise<number> {
    let inserted = 0;
    for (const item of items) {
      const key = itemKey(item);
      if (this.items.has(key)) continue;
      this.items.set(key, clone(item));
      const order = this.itemOrder.get(item.runId) ?? [];
      order.push(key);
      this.itemOrder.set(item.runId, order);
      inserted++;
    }
    return inserted;
  }

  async claimItems({ runId, limit, leaseMs, now }: ClaimOptions): Promise<BenchItem[]> {
    const claimed: BenchItem[] = [];
    for (const key of this.itemOrder.get(runId) ?? []) {
      if (claimed.length >= limit) break;
      const item = this.items.get(key);
      if (!item) continue;
      if (item.state !== "pending") continue;
      const next: BenchItem = { ...item, state: "leased", leasedUntil: now + leaseMs, attempts: item.attempts + 1 };
      this.items.set(key, next);
      claimed.push(clone(next));
    }
    return claimed;
  }

  async releaseExpiredLeases(runId: string, now: number): Promise<number> {
    let released = 0;
    for (const key of this.itemOrder.get(runId) ?? []) {
      const item = this.items.get(key);
      if (!item || item.state !== "leased") continue;
      if (item.leasedUntil !== null && item.leasedUntil > now) continue;
      this.items.set(key, { ...item, state: "pending", leasedUntil: null });
      released++;
    }
    return released;
  }

  async completeItem(id: string, result: ItemResult): Promise<void> {
    const item = this.items.get(id);
    if (!item) throw new Error(`Unknown item ${id}.`);
    this.items.set(id, { ...item, ...clone(result), leasedUntil: null });
  }

  async requeueItem(id: string, error: string): Promise<void> {
    const item = this.items.get(id);
    if (!item) throw new Error(`Unknown item ${id}.`);
    this.items.set(id, { ...item, state: "pending", leasedUntil: null, error });
  }

  async skipPending(runId: string): Promise<number> {
    let skipped = 0;
    for (const key of this.itemOrder.get(runId) ?? []) {
      const item = this.items.get(key);
      if (item?.state === "pending") {
        this.items.set(key, { ...item, state: "skipped", leasedUntil: null });
        skipped++;
      }
    }
    return skipped;
  }

  async skipItem(id: string): Promise<void> {
    const item = this.items.get(id);
    if (!item) throw new Error(`Unknown item ${id}.`);
    this.items.set(id, { ...item, state: "skipped", leasedUntil: null });
  }

  async getItem(id: string): Promise<BenchItem | null> {
    const item = this.items.get(id);
    return item ? clone(item) : null;
  }

  async listItems(
    runId: string,
    filter: ItemFilter,
    cursor: string | null,
    limit: number,
  ): Promise<{ items: BenchItem[]; nextCursor: string | null }> {
    const all = (this.itemOrder.get(runId) ?? [])
      .map((key) => this.items.get(key))
      .filter((item): item is BenchItem => Boolean(item))
      .filter((item) => matches(item, filter));
    const start = cursor ? all.findIndex((item) => item.id === cursor) + 1 : 0;
    const slice = all.slice(start, start + limit);
    const nextCursor = start + limit < all.length ? (slice.at(-1)?.id ?? null) : null;
    return { items: slice.map(clone), nextCursor };
  }

  async countItems(runId: string): Promise<Record<ItemState, number>> {
    const counts: Record<ItemState, number> = { pending: 0, leased: 0, done: 0, failed: 0, skipped: 0 };
    for (const key of this.itemOrder.get(runId) ?? []) {
      const item = this.items.get(key);
      if (item) counts[item.state]++;
    }
    return counts;
  }

  async listRunItems(runId: string): Promise<BenchItem[]> {
    return (this.itemOrder.get(runId) ?? [])
      .map((key) => this.items.get(key))
      .filter((item): item is BenchItem => Boolean(item))
      .map(clone);
  }

  async saveJudgment(judgment: BenchJudgment): Promise<void> {
    this.judgments.push(clone(judgment));
  }

  async listJudgments(runId: string): Promise<BenchJudgment[]> {
    return this.judgments.filter((judgment) => judgment.runId === runId).map(clone);
  }

  async saveLabel(label: PreferenceLabel): Promise<void> {
    this.labels.set(label.id, structuredClone(label));
  }

  async deleteLabel(id: string): Promise<boolean> {
    return this.labels.delete(id);
  }

  async listLabels(limit = 10_000): Promise<PreferenceLabel[]> {
    return [...this.labels.values()]
      .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
      .slice(0, limit)
      .map((label) => structuredClone(label));
  }

  async savePromptVersions(versions: readonly PromptVersion[]): Promise<void> {
    for (const version of versions) if (!this.promptVersions.has(version.id)) this.promptVersions.set(version.id, structuredClone(version));
  }

  async listPromptVersions(limit = 10_000): Promise<PromptVersion[]> {
    return [...this.promptVersions.values()]
      .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
      .slice(0, limit)
      .map((version) => structuredClone(version));
  }

  async deletePromptVersion(id: string): Promise<boolean> {
    return this.promptVersions.delete(id);
  }

  async saveWinnerRule(rule: WinnerRule): Promise<void> {
    if (!this.winnerRules.has(rule.id)) this.winnerRules.set(rule.id, { ...rule });
  }

  async listWinnerRules(): Promise<WinnerRule[]> {
    return [...this.winnerRules.values()].sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id)).map((rule) => ({ ...rule }));
  }

  async deleteWinnerRule(id: string): Promise<boolean> {
    return this.winnerRules.delete(id);
  }

  async saveDriftSchedule(schedule: DriftSchedule): Promise<void> {
    const existing = this.driftSchedules.get(schedule.id);
    this.driftSchedules.set(schedule.id, existing ? { ...existing, everyHours: schedule.everyHours, budgetPico: schedule.budgetPico, nextAt: schedule.nextAt } : { ...schedule });
  }

  async listDriftSchedules(): Promise<DriftSchedule[]> {
    return [...this.driftSchedules.values()].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)).map((entry) => ({ ...entry }));
  }

  async deleteDriftSchedule(id: string): Promise<boolean> {
    this.driftRuns = this.driftRuns.filter((run) => run.scheduleId !== id);
    return this.driftSchedules.delete(id);
  }

  async saveDriftRun(run: DriftRun): Promise<void> {
    if (!this.driftRuns.some((entry) => entry.scheduleId === run.scheduleId && entry.runId === run.runId)) this.driftRuns.push({ ...run });
  }

  saveRequestLog(log: RequestLog) { return this.requestLog.saveRequestLog(log); }
  listRequestLogs(input: Parameters<RequestLogStore["listRequestLogs"]>[0]) { return this.requestLog.listRequestLogs(input); }
  getRequestLog(id: string) { return this.requestLog.getRequestLog(id); }
  clearRequestLogs() { return this.requestLog.clearRequestLogs(); }
  pruneRequestLogs(before: number) { return this.requestLog.pruneRequestLogs(before); }
  requestRollup(since: number, bucketMs: number) { return this.requestLog.requestRollup(since, bucketMs); }
  requestSpendSince(since: number) { return this.requestLog.requestSpendSince(since); }
  keySpendSince(keyId: string, since: number) { return this.requestLog.keySpendSince(keyId, since); }
  insertAccessKey(key: AccessKey, hash: string) { return this.requestLog.insertAccessKey(key, hash); }
  listAccessKeys() { return this.requestLog.listAccessKeys(); }
  revokeAccessKey(id: string, at: number) { return this.requestLog.revokeAccessKey(id, at); }
  findAccessKeyByHash(hash: string) { return this.requestLog.findAccessKeyByHash(hash); }
  touchAccessKey(id: string, at: number) { return this.requestLog.touchAccessKey(id, at); }
  listRequestSamples(since: number, limit: number) { return this.requestLog.listRequestSamples(since, limit); }

  async listDriftRuns(scheduleId?: string): Promise<DriftRun[]> {
    return this.driftRuns.filter((run) => !scheduleId || run.scheduleId === scheduleId)
      .sort((a, b) => a.startedAt - b.startedAt || a.runId.localeCompare(b.runId)).map((run) => ({ ...run }));
  }
}

export function itemKey(item: Pick<BenchItem, "runId" | "taskId" | "candidateKey" | "repeatIdx">): string {
  return `${item.runId}|${item.taskId}|${item.candidateKey}|${item.repeatIdx}`;
}

function matches(item: BenchItem, filter: ItemFilter): boolean {
  if (filter.state && item.state !== filter.state) return false;
  if (filter.candidateKey && item.candidateKey !== filter.candidateKey) return false;
  if (filter.errors && !item.error) return false;
  if (filter.wrong && !(typeof item.score === "number" && item.score < 1)) return false;
  return true;
}
