/**
 * One migration set for SQLite and D1 (D1 is SQLite-compatible). Statements are
 * split so a driver can execute them one by one; each is idempotent.
 */
import { AUTH_MIGRATIONS } from "../../auth/migrations";

export const MIGRATIONS: readonly { id: string; statements: readonly string[] }[] = [
  {
    id: "0001_admin",
    statements: [
      `CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS policy_versions (
        id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        yaml TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        active INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE TABLE IF NOT EXISTS api_keys (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        note TEXT,
        hash TEXT NOT NULL UNIQUE,
        prefix TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER,
        rate_limit_per_min INTEGER,
        monthly_cap_usd REAL,
        revoked_at INTEGER
      )`,
      `CREATE TABLE IF NOT EXISTS stats_hourly (
        bucket_start INTEGER NOT NULL,
        endpoint_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        requests INTEGER NOT NULL DEFAULT 0,
        errors INTEGER NOT NULL DEFAULT 0,
        latency_sum_ms INTEGER NOT NULL DEFAULT 0,
        cost_pico INTEGER NOT NULL DEFAULT 0,
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (bucket_start, endpoint_id)
      )`,
      `CREATE TABLE IF NOT EXISTS endpoint_stats (
        endpoint_id TEXT PRIMARY KEY,
        ttfb_ms_ewma REAL,
        tokens_per_sec_ewma REAL,
        error_rate_ewma REAL,
        sample_count INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      )`,
    ],
  },
  {
    id: "0002_bench",
    statements: [
      `CREATE TABLE IF NOT EXISTS bench_suites (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL,
        license TEXT,
        attribution TEXT,
        content_hash TEXT NOT NULL,
        task_count INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS bench_tasks (
        id TEXT PRIMARY KEY,
        suite_id TEXT NOT NULL,
        task_index INTEGER NOT NULL,
        category TEXT NOT NULL,
        messages TEXT NOT NULL,
        scorer TEXT NOT NULL,
        expected TEXT,
        meta TEXT,
        FOREIGN KEY (suite_id) REFERENCES bench_suites(id) ON DELETE CASCADE
      )`,
      `CREATE INDEX IF NOT EXISTS idx_bench_tasks_suite ON bench_tasks(suite_id, task_index)`,
      `CREATE TABLE IF NOT EXISTS bench_runs (
        id TEXT PRIMARY KEY,
        suite_id TEXT NOT NULL,
        suite_name TEXT NOT NULL,
        status TEXT NOT NULL,
        config TEXT NOT NULL,
        manifest TEXT,
        summary TEXT,
        spend_pico INTEGER NOT NULL DEFAULT 0,
        stopped_at_budget INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        started_at INTEGER,
        finished_at INTEGER,
        error TEXT
      )`,
      `CREATE TABLE IF NOT EXISTS bench_items (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        candidate_key TEXT NOT NULL,
        candidate TEXT NOT NULL,
        repeat_idx INTEGER NOT NULL,
        state TEXT NOT NULL,
        leased_until INTEGER,
        attempts INTEGER NOT NULL DEFAULT 0,
        output TEXT,
        score REAL,
        score_detail TEXT,
        finish_reason TEXT,
        endpoint_id TEXT,
        provider_served TEXT,
        served_model TEXT,
        ttfb_ms REAL,
        total_ms REAL,
        tokens_in INTEGER,
        tokens_out INTEGER,
        cost_pico INTEGER NOT NULL DEFAULT 0,
        judge_cost_pico INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        request_log_id TEXT,
        UNIQUE (run_id, task_id, candidate_key, repeat_idx)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_bench_items_run_state ON bench_items(run_id, state)`,
      `CREATE TABLE IF NOT EXISTS bench_judgments (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        item_id TEXT NOT NULL,
        rubric_id TEXT NOT NULL,
        judge_model TEXT NOT NULL,
        passed INTEGER NOT NULL,
        score INTEGER NOT NULL,
        rationale TEXT NOT NULL,
        cost_pico INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      )`,
    ],
  },
  {
    id: "0003_labels",
    statements: [
      `CREATE TABLE IF NOT EXISTS preference_labels (
        id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        prompt_hash TEXT NOT NULL,
        task TEXT NOT NULL,
        candidates TEXT NOT NULL,
        winner_model_id TEXT NOT NULL,
        prompt TEXT
      )`,
      `CREATE INDEX IF NOT EXISTS idx_preference_labels_created ON preference_labels(created_at)`,
    ],
  },
  {
    id: "0004_prompt_versions",
    statements: [
      `CREATE TABLE IF NOT EXISTS prompt_versions (
        id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        family TEXT NOT NULL,
        prompt TEXT NOT NULL,
        label TEXT NOT NULL,
        model_id TEXT,
        check_kind TEXT,
        passes INTEGER,
        completed INTEGER,
        verdict TEXT,
        adjusted_p REAL,
        recommended INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE INDEX IF NOT EXISTS idx_prompt_versions_family ON prompt_versions(family, created_at)`,
    ],
  },
  {
    id: "0005_winner_rules",
    statements: [
      `CREATE TABLE IF NOT EXISTS routing_winner_rules (
        id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        run_id TEXT NOT NULL,
        task_type TEXT NOT NULL,
        model_id TEXT NOT NULL,
        evidence TEXT NOT NULL
      )`,
    ],
  },
  {
    id: "0006_drift",
    statements: [
      `CREATE TABLE IF NOT EXISTS drift_schedules (
        id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        source_run_id TEXT NOT NULL,
        every_hours INTEGER NOT NULL,
        budget_pico INTEGER NOT NULL,
        next_at INTEGER NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS drift_runs (
        schedule_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        budget_pico INTEGER NOT NULL,
        PRIMARY KEY (schedule_id, run_id)
      )`,
    ],
  },
  {
    id: "0007_request_log",
    statements: [
      `CREATE TABLE IF NOT EXISTS request_log (
        id TEXT PRIMARY KEY,
        at INTEGER NOT NULL,
        status TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        requested_model TEXT NOT NULL,
        served_model TEXT NOT NULL,
        latency_ms INTEGER NOT NULL,
        prompt_tokens INTEGER NOT NULL,
        completion_tokens INTEGER NOT NULL,
        cost_pico INTEGER NOT NULL,
        key_id TEXT,
        body TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_request_log_at ON request_log(at, id)`,
      `CREATE INDEX IF NOT EXISTS idx_request_log_key ON request_log(key_id, at)`,
    ],
  },
  {
    id: "0008_access_keys",
    statements: [
      `CREATE TABLE IF NOT EXISTS access_keys (
        id TEXT PRIMARY KEY,
        hash TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        last_used_at INTEGER,
        revoked_at INTEGER,
        body TEXT NOT NULL
      )`,
    ],
  },
  ...AUTH_MIGRATIONS,
];

export function migrationStatements(): string[] {
  return MIGRATIONS.flatMap((migration) => [...migration.statements]);
}
