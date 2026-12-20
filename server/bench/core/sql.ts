/**
 * SQL implementation of `BenchStore`. Portable: it talks to a tiny async
 * executor instead of a driver, so the same queries run on `node:sqlite`
 * locally and on D1 in a Worker. Every statement uses `?` placeholders; no
 * value is ever interpolated into SQL.
 *
 * The item table's UNIQUE (run_id, task_id, candidate_key, repeat_idx) keeps
 * `createItems` idempotent, and `claimItems` leases in one UPDATE so a crashed
 * step cannot hand the same item to two workers.
 */
import type { BenchItem, BenchRun, BenchSuite, BenchTask, ItemState } from "./schemas";
import { migrationStatements } from "./migrations";
import type { LabelCandidate, PreferenceLabel } from "../../labels/labels";
import type { PromptVersion } from "../../../src/lib/api/schemas";
import type { WinnerRule } from "../winner-rules";
import type { DriftRun, DriftSchedule } from "../drift";
import type { AccessKey, RequestLog, RequestPage } from "../../../src/lib/api/schemas";
import { sampleFromLog, type RequestBucket, type RequestSample } from "../../gateway/request-log";
import { picoFromUsd } from "../../core/money";
import type { BenchJudgment, BenchStore, ClaimOptions, ItemFilter, ItemResult } from "./storage";

export type BenchSqlValue = string | number | null;

export interface BenchSqlExecutor {
  /** Execute a write and return the number of changed rows. */
  run(sql: string, params?: readonly BenchSqlValue[]): Promise<number> | number;
  all<T>(sql: string, params?: readonly BenchSqlValue[]): Promise<T[]> | T[];
  get<T>(sql: string, params?: readonly BenchSqlValue[]): Promise<T | null> | T | null;
}

interface SuiteRow {
  id: string;
  name: string;
  description: string;
  source: string;
  license: string | null;
  attribution: string | null;
  content_hash: string;
  task_count: number;
  created_at: number;
}

interface TaskRow {
  id: string;
  suite_id: string;
  task_index: number;
  category: string;
  messages: string;
  scorer: string;
  expected: string | null;
  meta: string | null;
}

interface RunRow {
  id: string;
  suite_id: string;
  suite_name: string;
  status: string;
  config: string;
  manifest: string | null;
  summary: string | null;
  spend_pico: number;
  stopped_at_budget: number;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  error: string | null;
}

interface ItemRow {
  id: string;
  run_id: string;
  task_id: string;
  candidate_key: string;
  candidate: string;
  repeat_idx: number;
  state: string;
  leased_until: number | null;
  attempts: number;
  output: string | null;
  score: number | null;
  score_detail: string | null;
  finish_reason: string | null;
  endpoint_id: string | null;
  provider_served: string | null;
  served_model: string | null;
  ttfb_ms: number | null;
  total_ms: number | null;
  tokens_in: number | null;
  tokens_out: number | null;
  cost_pico: number;
  judge_cost_pico: number;
  error: string | null;
  request_log_id: string | null;
}

const ITEM_COLUMNS = `id, run_id, task_id, candidate_key, candidate, repeat_idx, state, leased_until, attempts,
  output, score, score_detail, finish_reason, endpoint_id, provider_served, served_model, ttfb_ms, total_ms,
  tokens_in, tokens_out, cost_pico, judge_cost_pico, error, request_log_id`;

/** Fixed patch mapping: keys never come from request input verbatim. */
const RUN_PATCH_COLUMNS = {
  status: "status",
  manifest: "manifest",
  summary: "summary",
  spendPico: "spend_pico",
  stoppedAtBudget: "stopped_at_budget",
  startedAt: "started_at",
  finishedAt: "finished_at",
  error: "error",
} as const;

export class SqlBenchStore implements BenchStore {
  constructor(private readonly db: BenchSqlExecutor) {}

  /** Idempotent: every migration statement is `IF NOT EXISTS`. */
  async migrate(): Promise<void> {
    for (const statement of migrationStatements()) await this.db.run(statement);
  }

  async insertSuite(suite: BenchSuite, tasks: readonly BenchTask[]): Promise<void> {
    if (tasks.length !== suite.taskCount) throw new Error("taskCount does not match the task list.");
    if (await this.getSuite(suite.id)) throw new Error(`Suite ${suite.id} already exists.`);
    await this.db.run(
      `INSERT INTO bench_suites (id, name, description, source, license, attribution, content_hash, task_count, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        suite.id,
        suite.name,
        suite.description,
        suite.source,
        suite.license ?? null,
        suite.attribution ?? null,
        suite.contentHash,
        suite.taskCount,
        suite.createdAt,
      ],
    );
    for (const task of tasks) {
      await this.db.run(
        `INSERT INTO bench_tasks (id, suite_id, task_index, category, messages, scorer, expected, meta)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          task.id,
          task.suiteId,
          task.index,
          task.category,
          JSON.stringify(task.messages),
          JSON.stringify(task.scorer),
          task.expected === undefined ? null : JSON.stringify(task.expected),
          task.meta === undefined ? null : JSON.stringify(task.meta),
        ],
      );
    }
  }

  async getSuite(id: string): Promise<BenchSuite | null> {
    const row = await this.db.get<SuiteRow>(
      `SELECT id, name, description, source, license, attribution, content_hash, task_count, created_at
       FROM bench_suites WHERE id = ?`,
      [id],
    );
    return row ? toSuite(row) : null;
  }

  async listSuites(): Promise<BenchSuite[]> {
    const rows = await this.db.all<SuiteRow>(
      `SELECT id, name, description, source, license, attribution, content_hash, task_count, created_at
       FROM bench_suites ORDER BY created_at DESC, id DESC`,
    );
    return rows.map(toSuite);
  }

  async deleteSuite(id: string): Promise<boolean> {
    await this.db.run("DELETE FROM bench_tasks WHERE suite_id = ?", [id]);
    return (await this.db.run("DELETE FROM bench_suites WHERE id = ?", [id])) > 0;
  }

  async listTasks(suiteId: string): Promise<BenchTask[]> {
    const rows = await this.db.all<TaskRow>(
      `SELECT id, suite_id, task_index, category, messages, scorer, expected, meta
       FROM bench_tasks WHERE suite_id = ? ORDER BY task_index ASC, id ASC`,
      [suiteId],
    );
    return rows.map(toTask);
  }

  async createRun(run: BenchRun): Promise<BenchRun> {
    await this.db.run(
      `INSERT INTO bench_runs (id, suite_id, suite_name, status, config, manifest, summary, spend_pico,
         stopped_at_budget, created_at, started_at, finished_at, error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        run.id,
        run.suiteId,
        run.suiteName,
        run.status,
        JSON.stringify(run.config),
        run.manifest === null ? null : JSON.stringify(run.manifest),
        run.summary === null ? null : JSON.stringify(run.summary),
        run.spendPico,
        run.stoppedAtBudget ? 1 : 0,
        run.createdAt,
        run.startedAt,
        run.finishedAt,
        run.error,
      ],
    );
    return run;
  }

  async getRun(id: string): Promise<BenchRun | null> {
    const row = await this.db.get<RunRow>(`${SELECT_RUN} WHERE id = ?`, [id]);
    return row ? toRun(row) : null;
  }

  async listRuns(): Promise<BenchRun[]> {
    const rows = await this.db.all<RunRow>(`${SELECT_RUN} ORDER BY created_at DESC, id DESC`);
    return rows.map(toRun);
  }

  async updateRun(id: string, patch: Parameters<BenchStore["updateRun"]>[1]): Promise<void> {
    const assignments: string[] = [];
    const params: BenchSqlValue[] = [];
    for (const [key, column] of Object.entries(RUN_PATCH_COLUMNS)) {
      if (!(key in patch)) continue;
      const value = (patch as Record<string, unknown>)[key];
      assignments.push(`${column} = ?`);
      params.push(
        value === undefined || value === null
          ? null
          : column === "manifest" || column === "summary"
            ? JSON.stringify(value)
            : typeof value === "boolean"
              ? value
                ? 1
                : 0
              : (value as string | number),
      );
    }
    if (assignments.length === 0) return;
    params.push(id);
    const changed = await this.db.run(`UPDATE bench_runs SET ${assignments.join(", ")} WHERE id = ?`, params);
    if (changed === 0 && !(await this.getRun(id))) throw new Error(`Unknown run ${id}.`);
  }

  async deleteRun(id: string): Promise<boolean> {
    await this.db.run("DELETE FROM bench_items WHERE run_id = ?", [id]);
    await this.db.run("DELETE FROM bench_judgments WHERE run_id = ?", [id]);
    return (await this.db.run("DELETE FROM bench_runs WHERE id = ?", [id])) > 0;
  }

  async reserveSpend(id: string, maximum: number, limit: number): Promise<boolean> {
    return (await this.db.run(
      "UPDATE bench_runs SET spend_pico = spend_pico + ? WHERE id = ? AND status IN ('running', 'finalizing', 'paused') AND spend_pico <= ?",
      [maximum, id, limit - maximum],
    )) === 1;
  }

  async settleSpend(id: string, reserved: number, actual: number): Promise<void> {
    await this.db.run("UPDATE bench_runs SET spend_pico = spend_pico + ? WHERE id = ?", [actual - reserved, id]);
  }

  async createItems(items: readonly BenchItem[]): Promise<number> {
    let inserted = 0;
    for (const item of items) {
      const changed = await this.db.run(
        `INSERT INTO bench_items (${ITEM_COLUMNS})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (run_id, task_id, candidate_key, repeat_idx) DO NOTHING`,
        [
          item.id,
          item.runId,
          item.taskId,
          item.candidateKey,
          JSON.stringify(item.candidate),
          item.repeatIdx,
          item.state,
          item.leasedUntil,
          item.attempts,
          item.output,
          item.score,
          item.scoreDetail === null ? null : JSON.stringify(item.scoreDetail),
          item.finishReason,
          item.endpointId,
          item.providerServed,
          item.servedModel,
          item.ttfbMs,
          item.totalMs,
          item.tokensIn,
          item.tokensOut,
          item.costPico,
          item.judgeCostPico,
          item.error,
          item.requestLogId,
        ],
      );
      inserted += changed;
    }
    return inserted;
  }

  async claimItems({ runId, limit, leaseMs, now }: ClaimOptions): Promise<BenchItem[]> {
    // One statement, so two workers cannot lease the same row. RETURNING is
    // supported by both node:sqlite and D1.
    const rows = await this.db.all<ItemRow>(
      `UPDATE bench_items
       SET state = 'leased', leased_until = ?, attempts = attempts + 1
       WHERE id IN (
         SELECT id FROM bench_items
         WHERE run_id = ? AND state = 'pending'
         ORDER BY rowid ASC
         LIMIT ?
       )
       RETURNING ${ITEM_COLUMNS}`,
      [now + leaseMs, runId, limit],
    );
    return rows.map(toItem);
  }

  async releaseExpiredLeases(runId: string, now: number): Promise<number> {
    return this.db.run(
      `UPDATE bench_items SET state = 'pending', leased_until = NULL
       WHERE run_id = ? AND state = 'leased' AND (leased_until IS NULL OR leased_until <= ?)`,
      [runId, now],
    );
  }

  async completeItem(id: string, result: ItemResult): Promise<void> {
    const changed = await this.db.run(
      `UPDATE bench_items SET state = ?, output = ?, score = ?, score_detail = ?, finish_reason = ?,
         endpoint_id = ?, provider_served = ?, served_model = ?, ttfb_ms = ?, total_ms = ?,
         tokens_in = ?, tokens_out = ?, cost_pico = ?, judge_cost_pico = ?, error = ?,
         request_log_id = ?, leased_until = NULL
       WHERE id = ?`,
      [
        result.state,
        result.output,
        result.score,
        result.scoreDetail === null ? null : JSON.stringify(result.scoreDetail),
        result.finishReason,
        result.endpointId,
        result.providerServed,
        result.servedModel,
        result.ttfbMs,
        result.totalMs,
        result.tokensIn,
        result.tokensOut,
        result.costPico,
        result.judgeCostPico,
        result.error,
        result.requestLogId,
        id,
      ],
    );
    if (changed === 0) throw new Error(`Unknown item ${id}.`);
  }

  async requeueItem(id: string, error: string): Promise<void> {
    const changed = await this.db.run(
      "UPDATE bench_items SET state = 'pending', leased_until = NULL, error = ? WHERE id = ?",
      [error, id],
    );
    if (changed === 0) throw new Error(`Unknown item ${id}.`);
  }

  async skipPending(runId: string): Promise<number> {
    return this.db.run(
      "UPDATE bench_items SET state = 'skipped', leased_until = NULL WHERE run_id = ? AND state = 'pending'",
      [runId],
    );
  }

  async skipItem(id: string): Promise<void> {
    const changed = await this.db.run(
      "UPDATE bench_items SET state = 'skipped', leased_until = NULL WHERE id = ?",
      [id],
    );
    if (changed === 0) throw new Error(`Unknown item ${id}.`);
  }

  async getItem(id: string): Promise<BenchItem | null> {
    const row = await this.db.get<ItemRow>(`SELECT ${ITEM_COLUMNS} FROM bench_items WHERE id = ?`, [id]);
    return row ? toItem(row) : null;
  }

  async listItems(
    runId: string,
    filter: ItemFilter,
    cursor: string | null,
    limit: number,
  ): Promise<{ items: BenchItem[]; nextCursor: string | null }> {
    const conditions = ["run_id = ?"];
    const params: BenchSqlValue[] = [runId];
    if (filter.state) {
      conditions.push("state = ?");
      params.push(filter.state);
    }
    if (filter.candidateKey) {
      conditions.push("candidate_key = ?");
      params.push(filter.candidateKey);
    }
    if (filter.errors) conditions.push("error IS NOT NULL");
    if (filter.wrong) conditions.push("score IS NOT NULL AND score < 1");
    if (cursor) {
      conditions.push("id > ?");
      params.push(cursor);
    }
    const rows = await this.db.all<ItemRow>(
      `SELECT ${ITEM_COLUMNS} FROM bench_items WHERE ${conditions.join(" AND ")}
       ORDER BY id ASC LIMIT ?`,
      [...params, limit + 1],
    );
    const page = rows.slice(0, limit);
    return {
      items: page.map(toItem),
      nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  async countItems(runId: string): Promise<Record<ItemState, number>> {
    const rows = await this.db.all<{ state: string; total: number }>(
      "SELECT state, COUNT(*) AS total FROM bench_items WHERE run_id = ? GROUP BY state",
      [runId],
    );
    const counts: Record<ItemState, number> = { pending: 0, leased: 0, done: 0, failed: 0, skipped: 0 };
    for (const row of rows) {
      if (row.state in counts) counts[row.state as ItemState] = Number(row.total);
    }
    return counts;
  }

  async listRunItems(runId: string): Promise<BenchItem[]> {
    const rows = await this.db.all<ItemRow>(
      `SELECT ${ITEM_COLUMNS} FROM bench_items WHERE run_id = ? ORDER BY id ASC`,
      [runId],
    );
    return rows.map(toItem);
  }

  async saveJudgment(judgment: BenchJudgment): Promise<void> {
    await this.db.run(
      `INSERT INTO bench_judgments (id, run_id, item_id, rubric_id, judge_model, passed, score, rationale, cost_pico, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        judgment.id,
        judgment.runId,
        judgment.itemId,
        judgment.rubricId,
        judgment.judgeModel,
        judgment.passed ? 1 : 0,
        judgment.score,
        judgment.rationale,
        judgment.costPico,
        judgment.createdAt,
      ],
    );
  }

  async listJudgments(runId: string): Promise<BenchJudgment[]> {
    const rows = await this.db.all<JudgmentRow>(
      `SELECT ${JUDGMENT_COLUMNS} FROM bench_judgments WHERE run_id = ? ORDER BY created_at ASC, id ASC`,
      [runId],
    );
    return rows.map(toJudgment);
  }

  async saveLabel(label: PreferenceLabel): Promise<void> {
    await this.db.run(
      `INSERT INTO preference_labels (id, created_at, prompt_hash, task, candidates, winner_model_id, prompt)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET created_at = excluded.created_at, prompt_hash = excluded.prompt_hash,
         task = excluded.task, candidates = excluded.candidates, winner_model_id = excluded.winner_model_id,
         prompt = excluded.prompt`,
      [label.id, label.createdAt, label.promptHash, label.task, JSON.stringify(label.candidates), label.winnerModelId, label.prompt],
    );
  }

  async deleteLabel(id: string): Promise<boolean> {
    return (await this.db.run(`DELETE FROM preference_labels WHERE id = ?`, [id])) > 0;
  }

  async listLabels(limit = 10_000): Promise<PreferenceLabel[]> {
    const rows = await this.db.all<LabelRow>(
      `SELECT id, created_at, prompt_hash, task, candidates, winner_model_id, prompt
       FROM preference_labels ORDER BY created_at DESC, id ASC LIMIT ?`,
      [limit],
    );
    return rows.map((row) => ({
      id: row.id,
      createdAt: row.created_at,
      promptHash: row.prompt_hash,
      task: row.task,
      candidates: JSON.parse(row.candidates) as LabelCandidate[],
      winnerModelId: row.winner_model_id,
      prompt: row.prompt,
    }));
  }

  async savePromptVersions(versions: readonly PromptVersion[]): Promise<void> {
    for (const version of versions) {
      await this.db.run(
        `INSERT INTO prompt_versions (id, created_at, family, prompt, label, model_id, check_kind, passes, completed, verdict, adjusted_p, recommended)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING`,
        [version.id, version.createdAt, version.family, version.prompt, version.label, version.modelId, version.check,
          version.passes, version.completed, version.verdict, version.adjustedPValue, version.recommended ? 1 : 0],
      );
    }
  }

  async listPromptVersions(limit = 10_000): Promise<PromptVersion[]> {
    const rows = await this.db.all<PromptVersionRow>(
      `SELECT id, created_at, family, prompt, label, model_id, check_kind, passes, completed, verdict, adjusted_p, recommended
       FROM prompt_versions ORDER BY created_at DESC, id ASC LIMIT ?`,
      [limit],
    );
    return rows.map((row) => ({
      id: row.id, createdAt: row.created_at, family: row.family, prompt: row.prompt, label: row.label,
      modelId: row.model_id, check: row.check_kind, passes: row.passes, completed: row.completed,
      verdict: row.verdict as PromptVersion["verdict"], adjustedPValue: row.adjusted_p, recommended: row.recommended === 1,
    }));
  }

  async deletePromptVersion(id: string): Promise<boolean> {
    return (await this.db.run(`DELETE FROM prompt_versions WHERE id = ?`, [id])) > 0;
  }

  async saveWinnerRule(rule: WinnerRule): Promise<void> {
    await this.db.run(
      `INSERT INTO routing_winner_rules (id, created_at, run_id, task_type, model_id, evidence) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`,
      [rule.id, rule.createdAt, rule.runId, rule.taskType, rule.modelId, rule.evidence],
    );
  }

  async listWinnerRules(): Promise<WinnerRule[]> {
    const rows = await this.db.all<{ id: string; created_at: number; run_id: string; task_type: string; model_id: string; evidence: string }>(
      `SELECT id, created_at, run_id, task_type, model_id, evidence FROM routing_winner_rules ORDER BY created_at DESC, id ASC`,
    );
    return rows.map((row) => ({
      id: row.id, createdAt: row.created_at, runId: row.run_id, taskType: row.task_type as WinnerRule["taskType"],
      modelId: row.model_id, evidence: row.evidence,
    }));
  }

  async deleteWinnerRule(id: string): Promise<boolean> {
    return (await this.db.run(`DELETE FROM routing_winner_rules WHERE id = ?`, [id])) > 0;
  }

  async saveDriftSchedule(schedule: DriftSchedule): Promise<void> {
    await this.db.run(
      `INSERT INTO drift_schedules (id, created_at, source_run_id, every_hours, budget_pico, next_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET every_hours = excluded.every_hours, budget_pico = excluded.budget_pico, next_at = excluded.next_at`,
      [schedule.id, schedule.createdAt, schedule.sourceRunId, schedule.everyHours, schedule.budgetPico, schedule.nextAt],
    );
  }

  async listDriftSchedules(): Promise<DriftSchedule[]> {
    const rows = await this.db.all<{ id: string; created_at: number; source_run_id: string; every_hours: number; budget_pico: number; next_at: number }>(
      `SELECT id, created_at, source_run_id, every_hours, budget_pico, next_at FROM drift_schedules ORDER BY created_at ASC, id ASC`,
    );
    return rows.map((row) => ({
      id: row.id, createdAt: row.created_at, sourceRunId: row.source_run_id, everyHours: row.every_hours,
      budgetPico: Number(row.budget_pico), nextAt: row.next_at,
    }));
  }

  async deleteDriftSchedule(id: string): Promise<boolean> {
    await this.db.run(`DELETE FROM drift_runs WHERE schedule_id = ?`, [id]);
    return (await this.db.run(`DELETE FROM drift_schedules WHERE id = ?`, [id])) > 0;
  }

  async saveDriftRun(run: DriftRun): Promise<void> {
    await this.db.run(
      `INSERT INTO drift_runs (schedule_id, run_id, started_at, budget_pico) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      [run.scheduleId, run.runId, run.startedAt, run.budgetPico],
    );
  }

  async saveRequestLog(log: RequestLog): Promise<void> {
    await this.db.run(
      `INSERT INTO request_log (id, at, status, provider_id, requested_model, served_model, latency_ms, prompt_tokens, completion_tokens, cost_pico, key_id, body)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      [log.id, log.at, log.status, log.providerId, log.requestedModel, log.servedModel, Math.round(log.latencyMs),
        log.promptTokens, log.completionTokens, picoFromUsd(log.costUsd), log.keyId ?? null, JSON.stringify(log)],
    );
  }

  async listRequestLogs(input: { cursor: string | null; limit: number; status?: "ok" | "error" }): Promise<RequestPage> {
    const where: string[] = [];
    const params: BenchSqlValue[] = [];
    if (input.status) {
      where.push("status = ?");
      params.push(input.status);
    }
    const total = Number((await this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM request_log${where.length ? ` WHERE ${where.join(" AND ")}` : ""}`, params))?.n ?? 0);
    const cursor = parseRequestCursor(input.cursor);
    if (cursor) {
      where.push("(at < ? OR (at = ? AND id < ?))");
      params.push(cursor.at, cursor.at, cursor.id);
    }
    const rows = await this.db.all<{ body: string; at: number; id: string }>(
      `SELECT body, at, id FROM request_log${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY at DESC, id DESC LIMIT ?`,
      [...params, input.limit + 1],
    );
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => JSON.parse(row.body) as RequestLog),
      total,
      nextCursor: rows.length > input.limit && last ? `${last.at}_${last.id}` : null,
    };
  }

  async getRequestLog(id: string): Promise<RequestLog | null> {
    const row = await this.db.get<{ body: string }>(`SELECT body FROM request_log WHERE id = ?`, [id]);
    return row ? (JSON.parse(row.body) as RequestLog) : null;
  }

  async clearRequestLogs(): Promise<number> {
    return this.db.run(`DELETE FROM request_log`);
  }

  async pruneRequestLogs(before: number): Promise<number> {
    return this.db.run(`DELETE FROM request_log WHERE at < ?`, [before]);
  }

  async requestRollup(since: number, bucketMs: number): Promise<RequestBucket[]> {
    const rows = await this.db.all<{ start: number; requests: number; errors: number; latency_sum: number; cost_pico: number }>(
      `SELECT at - (at % ?) AS start, COUNT(*) AS requests, SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS errors,
              SUM(latency_ms) AS latency_sum, SUM(cost_pico) AS cost_pico
         FROM request_log WHERE at >= ? GROUP BY start ORDER BY start`,
      [bucketMs, since],
    );
    return rows.map((row) => ({
      start: Number(row.start), requests: Number(row.requests), errors: Number(row.errors),
      latencySum: Number(row.latency_sum ?? 0), costPico: Number(row.cost_pico ?? 0),
    }));
  }

  async keySpendSince(keyId: string, since: number): Promise<number> {
    return Number((await this.db.get<{ total: number | null }>(`SELECT SUM(cost_pico) AS total FROM request_log WHERE key_id = ? AND at >= ?`, [keyId, since]))?.total ?? 0);
  }

  async insertAccessKey(key: AccessKey, hash: string): Promise<void> {
    await this.db.run(
      `INSERT INTO access_keys (id, hash, created_at, last_used_at, revoked_at, body) VALUES (?, ?, ?, ?, ?, ?)`,
      [key.id, hash, key.createdAt, key.lastUsedAt, key.revokedAt ?? null, JSON.stringify(key)],
    );
  }

  async listAccessKeys(): Promise<AccessKey[]> {
    const rows = await this.db.all<AccessKeyRow>(`SELECT body, last_used_at, revoked_at FROM access_keys WHERE revoked_at IS NULL ORDER BY created_at, id`);
    return rows.map(keyFromRow);
  }

  async revokeAccessKey(id: string, at: number): Promise<boolean> {
    return (await this.db.run(`UPDATE access_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`, [at, id])) > 0;
  }

  async findAccessKeyByHash(hash: string): Promise<AccessKey | null> {
    const row = await this.db.get<AccessKeyRow>(`SELECT body, last_used_at, revoked_at FROM access_keys WHERE hash = ? AND revoked_at IS NULL`, [hash]);
    return row ? keyFromRow(row) : null;
  }

  async touchAccessKey(id: string, at: number): Promise<void> {
    await this.db.run(`UPDATE access_keys SET last_used_at = ? WHERE id = ?`, [at, id]);
  }

  async requestSpendSince(since: number): Promise<number> {
    return Number((await this.db.get<{ total: number | null }>(`SELECT SUM(cost_pico) AS total FROM request_log WHERE at >= ?`, [since]))?.total ?? 0);
  }

  async listRequestSamples(since: number, limit: number): Promise<RequestSample[]> {
    const rows = await this.db.all<{ body: string; cost_pico: number }>(
      `SELECT body, cost_pico FROM request_log WHERE at >= ? ORDER BY at DESC, id DESC LIMIT ?`,
      [since, limit],
    );
    return rows.map((row) => sampleFromLog(JSON.parse(row.body) as RequestLog, Number(row.cost_pico)));
  }

  async listDriftRuns(scheduleId?: string): Promise<DriftRun[]> {
    const rows = await this.db.all<{ schedule_id: string; run_id: string; started_at: number; budget_pico: number }>(
      scheduleId
        ? `SELECT schedule_id, run_id, started_at, budget_pico FROM drift_runs WHERE schedule_id = ? ORDER BY started_at ASC, run_id ASC`
        : `SELECT schedule_id, run_id, started_at, budget_pico FROM drift_runs ORDER BY started_at ASC, run_id ASC`,
      scheduleId ? [scheduleId] : [],
    );
    return rows.map((row) => ({ scheduleId: row.schedule_id, runId: row.run_id, startedAt: row.started_at, budgetPico: Number(row.budget_pico) }));
  }
}

interface PromptVersionRow {
  id: string;
  created_at: number;
  family: string;
  prompt: string;
  label: string;
  model_id: string | null;
  check_kind: string | null;
  passes: number | null;
  completed: number | null;
  verdict: string | null;
  adjusted_p: number | null;
  recommended: number;
}

interface LabelRow {
  id: string;
  created_at: number;
  prompt_hash: string;
  task: string;
  candidates: string;
  winner_model_id: string;
  prompt: string | null;
}

interface JudgmentRow {
  id: string;
  run_id: string;
  item_id: string;
  rubric_id: string;
  judge_model: string;
  passed: number;
  score: number;
  rationale: string;
  cost_pico: number;
  created_at: number;
}

const JUDGMENT_COLUMNS = `id, run_id, item_id, rubric_id, judge_model, passed, score, rationale, cost_pico, created_at`;

function toJudgment(row: JudgmentRow): BenchJudgment {
  return {
    id: row.id,
    runId: row.run_id,
    itemId: row.item_id,
    rubricId: row.rubric_id,
    judgeModel: row.judge_model,
    passed: Boolean(row.passed),
    score: Number(row.score),
    rationale: row.rationale,
    costPico: Number(row.cost_pico),
    createdAt: Number(row.created_at),
  };
}

const SELECT_RUN = `SELECT id, suite_id, suite_name, status, config, manifest, summary, spend_pico,
  stopped_at_budget, created_at, started_at, finished_at, error FROM bench_runs`;

function toSuite(row: SuiteRow): BenchSuite {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    source: row.source as BenchSuite["source"],
    ...(row.license === null ? {} : { license: row.license }),
    ...(row.attribution === null ? {} : { attribution: row.attribution }),
    contentHash: row.content_hash,
    taskCount: Number(row.task_count),
    createdAt: Number(row.created_at),
  };
}

function toTask(row: TaskRow): BenchTask {
  return {
    id: row.id,
    suiteId: row.suite_id,
    index: Number(row.task_index),
    category: row.category as BenchTask["category"],
    messages: JSON.parse(row.messages) as BenchTask["messages"],
    scorer: JSON.parse(row.scorer) as BenchTask["scorer"],
    ...(row.expected === null ? {} : { expected: JSON.parse(row.expected) }),
    ...(row.meta === null ? {} : { meta: JSON.parse(row.meta) }),
  };
}

function toRun(row: RunRow): BenchRun {
  return {
    id: row.id,
    suiteId: row.suite_id,
    suiteName: row.suite_name,
    status: row.status as BenchRun["status"],
    config: JSON.parse(row.config) as BenchRun["config"],
    manifest: row.manifest === null ? null : (JSON.parse(row.manifest) as BenchRun["manifest"]),
    summary: row.summary === null ? null : JSON.parse(row.summary),
    spendPico: Number(row.spend_pico),
    stoppedAtBudget: Number(row.stopped_at_budget) === 1,
    createdAt: Number(row.created_at),
    startedAt: row.started_at === null ? null : Number(row.started_at),
    finishedAt: row.finished_at === null ? null : Number(row.finished_at),
    error: row.error,
  };
}

function toItem(row: ItemRow): BenchItem {
  return {
    id: row.id,
    runId: row.run_id,
    taskId: row.task_id,
    candidateKey: row.candidate_key,
    candidate: JSON.parse(row.candidate) as BenchItem["candidate"],
    repeatIdx: Number(row.repeat_idx),
    state: row.state as ItemState,
    leasedUntil: row.leased_until === null ? null : Number(row.leased_until),
    attempts: Number(row.attempts),
    output: row.output,
    score: row.score === null ? null : Number(row.score),
    scoreDetail: row.score_detail === null ? null : JSON.parse(row.score_detail),
    finishReason: row.finish_reason,
    endpointId: row.endpoint_id,
    providerServed: row.provider_served,
    servedModel: row.served_model,
    ttfbMs: row.ttfb_ms === null ? null : Number(row.ttfb_ms),
    totalMs: row.total_ms === null ? null : Number(row.total_ms),
    tokensIn: row.tokens_in === null ? null : Number(row.tokens_in),
    tokensOut: row.tokens_out === null ? null : Number(row.tokens_out),
    costPico: Number(row.cost_pico),
    judgeCostPico: Number(row.judge_cost_pico),
    error: row.error,
    requestLogId: row.request_log_id,
  };
}

interface AccessKeyRow {
  body: string;
  last_used_at: number | null;
  revoked_at: number | null;
}

/** Usage columns change after insert; the JSON body holds the rest. */
function keyFromRow(row: AccessKeyRow): AccessKey {
  return { ...(JSON.parse(row.body) as AccessKey), lastUsedAt: row.last_used_at === null ? null : Number(row.last_used_at), revokedAt: row.revoked_at === null ? null : Number(row.revoked_at) };
}

/** Cursor `<at>_<id>`; anything else starts at the newest entry. */
function parseRequestCursor(cursor: string | null): { at: number; id: string } | null {
  const match = cursor ? /^(\d+)_(.+)$/.exec(cursor) : null;
  return match ? { at: Number(match[1]), id: match[2]! } : null;
}
