import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { migrationStatements } from "./migrations";
import { MemoryBenchStore } from "./memory";
import { buildRun, buildSuite, createRunItems, sampleTasks } from "./factory";
import { runConfigSchema, taskSchema, type RunConfig } from "./schemas";

function config(overrides: Partial<RunConfig> = {}): RunConfig {
  return runConfigSchema.parse({
    suiteId: "suite_1",
    candidates: [{ kind: "model", modelId: "author/small" }],
    budgetUsd: 1,
    ...overrides,
  });
}

describe("migrations", () => {
  it("apply cleanly on SQLite and are idempotent", () => {
    const db = new DatabaseSync(":memory:");
    for (const statement of migrationStatements()) db.exec(statement);
    for (const statement of migrationStatements()) db.exec(statement);
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => String((row as { name: unknown }).name));
    expect(tables).toEqual(
      expect.arrayContaining([
        "api_keys",
        "bench_items",
        "bench_judgments",
        "bench_runs",
        "bench_suites",
        "bench_tasks",
        "endpoint_stats",
        "policy_versions",
        "settings",
        "stats_hourly",
      ]),
    );
  });

  it("enforces the benchmark item unique key at the database level", () => {
    const db = new DatabaseSync(":memory:");
    for (const statement of migrationStatements()) db.exec(statement);
    const insert = db.prepare(
      `INSERT INTO bench_items (id, run_id, task_id, candidate_key, candidate, repeat_idx, state)
       VALUES (?, ?, ?, ?, ?, ?, 'pending')
       ON CONFLICT (run_id, task_id, candidate_key, repeat_idx) DO NOTHING`,
    );
    const values = ["i1", "r1", "t1", "model:a", '{"kind":"model","modelId":"a"}', 0];
    insert.run(...values);
    insert.run(...values);
    const row = db.prepare("SELECT COUNT(*) AS n FROM bench_items").get() as { n: number };
    expect(row.n).toBe(1);
  });
});

describe("memory store", () => {
  it("creates items idempotently across a crash and retry", async () => {
    const store = new MemoryBenchStore();
    const { suite, tasks } = buildSuite({
      name: "Test",
      source: "manual",
      now: 1,
      tasks: [{ messages: [{ role: "user", content: "2+2" }], scorer: { kind: "numeric" }, expected: 4 }],
    });
    await store.insertSuite(suite, tasks);
    const run = buildRun({ suite, config: config(), now: 1 });
    await store.createRun(run);

    const items = createRunItems(run, tasks, [{ kind: "model", modelId: "a/b" }]);
    expect(await store.createItems(items)).toBe(1);
    expect(await store.createItems(items)).toBe(0);
    expect(await store.countItems(run.id)).toMatchObject({ pending: 1 });
  });

  it("leases at most the step limit and releases expired leases", async () => {
    const store = new MemoryBenchStore();
    const { suite, tasks } = buildSuite({
      name: "Test",
      source: "manual",
      now: 1,
      tasks: Array.from({ length: 5 }, (_, i) => ({
        messages: [{ role: "user" as const, content: `q${i}` }],
        scorer: { kind: "none" as const },
      })),
    });
    await store.insertSuite(suite, tasks);
    const run = buildRun({ suite, config: config(), now: 1 });
    await store.createRun(run);
    await store.createItems(createRunItems(run, tasks, [{ kind: "model", modelId: "a/b" }]));

    const first = await store.claimItems({ runId: run.id, limit: 2, leaseMs: 100, now: 1_000 });
    expect(first).toHaveLength(2);
    expect(first.every((item) => item.state === "leased" && item.attempts === 1)).toBe(true);

    const early = await store.claimItems({ runId: run.id, limit: 5, leaseMs: 100, now: 1_050 });
    expect(early).toHaveLength(3);

    // The first two leases (1000 + 100 ms) and the next three (1050 + 100 ms)
    // have all expired by 5000 ms; releasing twice is idempotent.
    expect(await store.releaseExpiredLeases(run.id, 5_000)).toBe(5);
    expect(await store.releaseExpiredLeases(run.id, 5_000)).toBe(0);
    const reclaimed = await store.claimItems({ runId: run.id, limit: 5, leaseMs: 100, now: 5_001 });
    expect(reclaimed).toHaveLength(5);
    expect(reclaimed[0]!.attempts).toBe(2);
  });
});

describe("sampling", () => {
  it("is deterministic and bounded", () => {
    const tasks = Array.from({ length: 10 }, (_, index) =>
      taskSchema.parse({
        id: `t${index}`,
        suiteId: "s",
        index,
        category: "general",
        messages: [{ role: "user", content: `q${index}` }],
        scorer: { kind: "none" },
      }),
    );
    expect(sampleTasks(tasks, 4, 3).map((t) => t.index)).toEqual(sampleTasks(tasks, 4, 3).map((t) => t.index));
    expect(sampleTasks(tasks, 4, 3)).toHaveLength(4);
    expect(sampleTasks(tasks, undefined, 3)).toHaveLength(10);
  });
});
