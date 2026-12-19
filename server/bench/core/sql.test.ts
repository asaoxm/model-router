import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildRun, buildSuite, createRunItems } from "./factory";
import { runConfigSchema, type RunConfig } from "./schemas";
import { openSqliteBenchStore } from "./local/sqlite";
import { MemoryBenchStore } from "./memory";
import type { BenchStore } from "./storage";
import type { SqlBenchStore } from "./sql";

function config(overrides: Partial<RunConfig> = {}): RunConfig {
  return runConfigSchema.parse({
    suiteId: "suite_1",
    candidates: [{ kind: "model", modelId: "author/small" }],
    budgetUsd: 1,
    ...overrides,
  });
}

async function seeded(store: BenchStore, taskCount = 3) {
  const { suite, tasks } = buildSuite({
    id: "suite_1",
    name: "Test",
    source: "manual",
    now: 1,
    tasks: Array.from({ length: taskCount }, (_, i) => ({
      messages: [{ role: "user" as const, content: `q${i}` }],
      scorer: { kind: "none" as const },
      expected: i,
      meta: { i },
    })),
  });
  await store.insertSuite(suite, tasks);
  const run = buildRun({ id: "run_1", suite, config: config(), now: 1 });
  await store.createRun(run);
  const items = createRunItems(run, tasks, [{ kind: "model", modelId: "author/small" }]);
  return { suite, tasks, run, items };
}

async function sqlStore(): Promise<{ store: SqlBenchStore }> {
  const store = openSqliteBenchStore(":memory:");
  await store.migrate();
  return { store };
}

describe("SqlBenchStore", () => {
  it("migrates idempotently and round-trips suites and tasks", async () => {
    const { store } = await sqlStore();
    await store.migrate();
    const { suite, tasks } = await seeded(store);

    expect(await store.getSuite(suite.id)).toEqual(suite);
    expect(await store.listSuites()).toEqual([suite]);
    expect(await store.listTasks(suite.id)).toEqual(tasks);
    await expect(store.insertSuite(suite, tasks)).rejects.toThrow("already exists");

    expect(await store.deleteSuite(suite.id)).toBe(true);
    expect(await store.deleteSuite(suite.id)).toBe(false);
    expect(await store.listTasks(suite.id)).toEqual([]);
  });

  it("inserts items idempotently and leases atomically", async () => {
    const { store } = await sqlStore();
    const { run, items } = await seeded(store, 5);

    expect(await store.createItems(items)).toBe(5);
    expect(await store.createItems(items)).toBe(0);
    expect(await store.countItems(run.id)).toMatchObject({ pending: 5 });

    const first = await store.claimItems({ runId: run.id, limit: 2, leaseMs: 100, now: 1_000 });
    expect(first).toHaveLength(2);
    expect(first.every((item) => item.state === "leased" && item.attempts === 1 && item.leasedUntil === 1_100)).toBe(true);

    // A second worker gets different rows.
    const second = await store.claimItems({ runId: run.id, limit: 2, leaseMs: 100, now: 1_000 });
    expect(second.map((item) => item.id)).not.toEqual(first.map((item) => item.id));
    expect(new Set([...first, ...second].map((item) => item.id)).size).toBe(4);

    expect(await store.releaseExpiredLeases(run.id, 1_050)).toBe(0);
    expect(await store.releaseExpiredLeases(run.id, 5_000)).toBe(4);
    expect(await store.releaseExpiredLeases(run.id, 5_000)).toBe(0);

    const reclaimed = await store.claimItems({ runId: run.id, limit: 5, leaseMs: 100, now: 5_001 });
    expect(reclaimed).toHaveLength(5);
    expect(reclaimed[0]!.attempts).toBe(2);
  });

  it("completes, requeues, skips and filters items", async () => {
    const { store } = await sqlStore();
    const { run, items } = await seeded(store, 3);
    await store.createItems(items);

    const [a, b, c] = items as [typeof items[0], typeof items[0], typeof items[0]];
    await store.completeItem(a.id, {
      state: "done",
      output: "4",
      score: 1,
      scoreDetail: { kind: "exact" },
      finishReason: "stop",
      endpointId: "openai/gpt@v1",
      providerServed: "openai",
      servedModel: "author/small",
      ttfbMs: 12,
      totalMs: 34,
      tokensIn: 5,
      tokensOut: 6,
      costPico: 7,
      judgeCostPico: 3,
      error: null,
      requestLogId: "req_1",
    });
    await store.completeItem(b.id, {
      state: "done",
      output: "wrong",
      score: 0,
      scoreDetail: null,
      finishReason: "stop",
      endpointId: null,
      providerServed: null,
      servedModel: null,
      ttfbMs: null,
      totalMs: null,
      tokensIn: null,
      tokensOut: null,
      costPico: 0,
      judgeCostPico: 0,
      error: null,
      requestLogId: null,
    });

    expect(await store.requeueItem(c.id, "rate limited")).toBeUndefined();
    expect((await store.getItem(c.id))?.error).toBe("rate limited");
    expect(await store.claimItems({ runId: run.id, limit: 1, leaseMs: 100, now: 10 })).toEqual([
      expect.objectContaining({ id: c.id, state: "leased", attempts: 1 }),
    ]);
    await store.skipItem(c.id);

    expect(await store.countItems(run.id)).toEqual({ pending: 0, leased: 0, done: 2, failed: 0, skipped: 1 });

    const wrong = await store.listItems(run.id, { wrong: true }, null, 10);
    expect(wrong.items.map((item) => item.id)).toEqual([b.id]);

    const paged = await store.listItems(run.id, {}, null, 2);
    expect(paged.items).toHaveLength(2);
    expect(paged.nextCursor).toBe(paged.items[1]!.id);
    const next = await store.listItems(run.id, {}, paged.nextCursor, 2);
    expect(next.items.map((item) => item.id)).toEqual([c.id]);
    expect(next.nextCursor).toBeNull();

    const done = await store.listRunItems(run.id);
    expect(done.find((item) => item.id === a.id)).toMatchObject({
      score: 1,
      scoreDetail: { kind: "exact" },
      providerServed: "openai",
      judgeCostPico: 3,
      requestLogId: "req_1",
    });
  });

  it("updates runs and deletes their items", async () => {
    const { store } = await sqlStore();
    const { run, items } = await seeded(store, 2);
    await store.createItems(items);

    await store.updateRun(run.id, {
      status: "running",
      spendPico: 42,
      stoppedAtBudget: true,
      startedAt: 5,
      manifest: {
        catalogVersion: "v1",
        gatewayVersion: "g",
        policyVersion: null,
        suiteHash: "s",
        configHash: "c",
        startedAt: 5,
        endpointsServed: { "model:author/small": ["openai"] },
        energyTableVersion: "estimate-v1",
      },
      summary: { passRate: 0.5 },
      error: "note",
    });

    expect(await store.getRun(run.id)).toMatchObject({
      status: "running",
      spendPico: 42,
      stoppedAtBudget: true,
      startedAt: 5,
      summary: { passRate: 0.5 },
      manifest: { endpointsServed: { "model:author/small": ["openai"] } },
    });
    expect(await store.listRuns()).toHaveLength(1);

    await store.saveJudgment({
      id: "j1",
      runId: run.id,
      itemId: items[0]!.id,
      rubricId: "r",
      judgeModel: "judge/model",
      passed: true,
      score: 1,
      rationale: "ok",
      costPico: 9,
      createdAt: 6,
    });
    expect(await store.listJudgments(run.id)).toEqual([
      {
        id: "j1",
        runId: run.id,
        itemId: items[0]!.id,
        rubricId: "r",
        judgeModel: "judge/model",
        passed: true,
        score: 1,
        rationale: "ok",
        costPico: 9,
        createdAt: 6,
      },
    ]);

    expect(await store.deleteRun(run.id)).toBe(true);
    expect(await store.listJudgments(run.id)).toEqual([]);
    expect(await store.deleteRun(run.id)).toBe(false);
    expect(await store.listRunItems(run.id)).toEqual([]);
    expect(await store.getRun(run.id)).toBeNull();
  });

  it("keeps leased items across a reopen and resumes them (crash-resume)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bench-sql-"));
    const path = join(dir, "bench.db");
    const stores: Array<ReturnType<typeof openSqliteBenchStore>> = [];
    try {
      const first = openSqliteBenchStore(path);
      stores.push(first);
      await first.migrate();
      const { suite, tasks, run, items } = await seeded(first, 3);
      expect(await first.createItems(items)).toBe(3);
      const leased = await first.claimItems({ runId: run.id, limit: 1, leaseMs: 50, now: 1_000 });
      expect(leased).toHaveLength(1);

      // A new process opens the same file: suite, run and the lease survive.
      const second = openSqliteBenchStore(path);
      stores.push(second);
      await second.migrate();
      expect(await second.getSuite(suite.id)).toEqual(suite);
      expect(await second.listTasks(suite.id)).toEqual(tasks);
      expect(await second.getRun(run.id)).toMatchObject({ id: run.id, status: "ready" });
      expect(await second.countItems(run.id)).toMatchObject({ pending: 2, leased: 1 });
      await first.updateRun(run.id, { status: "running" });
      const reservations = await Promise.all([first.reserveSpend(run.id, 70, 100), second.reserveSpend(run.id, 70, 100)]);
      expect(reservations.filter(Boolean)).toHaveLength(1);
      expect((await second.getRun(run.id))?.spendPico).toBe(70);
      await second.settleSpend(run.id, 70, 20);
      expect(await first.reserveSpend(run.id, 80, 100)).toBe(true);

      expect(await second.releaseExpiredLeases(run.id, 10_000)).toBe(1);
      const resumed = await second.claimItems({ runId: run.id, limit: 3, leaseMs: 50, now: 10_001 });
      expect(resumed).toHaveLength(3);
      expect(new Set(resumed.map((item) => item.id)).size).toBe(3);
    } finally {
      for (const store of stores.reverse()) store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("matches the memory store on the shared contract essentials", async () => {
    const memory = new MemoryBenchStore();
    const { store } = await sqlStore();
    const seededMemory = await seeded(memory);
    const seededSql = await seeded(store);

    expect(await memory.createItems(seededMemory.items)).toBe(await store.createItems(seededSql.items));
    expect(await memory.countItems(seededMemory.run.id)).toEqual(await store.countItems(seededSql.run.id));
    expect(await memory.listTasks(seededMemory.suite.id)).toEqual(await store.listTasks(seededSql.suite.id));
  });

  it("saves, lists and deletes prompt versions the same way as the memory store", async () => {
    const version = (id: string, createdAt: number) => ({
      id, createdAt, family: "Capitals", prompt: `Capital of {{input}} (${id})`, label: "Variant 2 · Answer only",
      modelId: "ollama/qwen3.5-2b", check: "exact", passes: 5, completed: 6, verdict: "no-clear-difference" as const,
      adjustedPValue: 0.2, recommended: false,
    });
    const memory = new MemoryBenchStore();
    const { store } = await sqlStore();
    for (const target of [memory, store] as BenchStore[]) {
      await target.savePromptVersions([version("a", 1), version("b", 2)]);
      await target.savePromptVersions([{ ...version("a", 1), prompt: "changed" }]); // ids never overwrite
    }
    const listed = await store.listPromptVersions();
    expect(listed.map((entry) => entry.id)).toEqual(["b", "a"]);
    expect(listed[1]).toEqual(version("a", 1));
    expect(await memory.listPromptVersions()).toEqual(listed);
    expect(await store.deletePromptVersion("a")).toBe(true);
    expect(await store.deletePromptVersion("a")).toBe(false);
    expect((await store.listPromptVersions(1)).map((entry) => entry.id)).toEqual(["b"]);
  });

  it("keeps winner rules and drift schedules the same way as the memory store", async () => {
    const memory = new MemoryBenchStore();
    const { store } = await sqlStore();
    for (const target of [memory, store] as BenchStore[]) {
      await target.saveWinnerRule({ id: "w1", createdAt: 1, runId: "r", taskType: "code", modelId: "a/b", evidence: "e" });
      await target.saveWinnerRule({ id: "w2", createdAt: 2, runId: "r", taskType: "math", modelId: "a/c", evidence: "e" });
      await target.saveDriftSchedule({ id: "d1", createdAt: 1, sourceRunId: "r", everyHours: 24, budgetPico: 5_000_000, nextAt: 10 });
      await target.saveDriftSchedule({ id: "d1", createdAt: 9, sourceRunId: "other", everyHours: 12, budgetPico: 7, nextAt: 20 });
      await target.saveDriftRun({ scheduleId: "d1", runId: "r2", startedAt: 5, budgetPico: 7 });
      await target.saveDriftRun({ scheduleId: "d1", runId: "r2", startedAt: 5, budgetPico: 7 });
    }
    expect((await store.listWinnerRules()).map((rule) => rule.id)).toEqual(["w2", "w1"]);
    expect(await memory.listWinnerRules()).toEqual(await store.listWinnerRules());
    expect(await store.listDriftSchedules()).toEqual([{ id: "d1", createdAt: 1, sourceRunId: "r", everyHours: 12, budgetPico: 7, nextAt: 20 }]);
    expect(await memory.listDriftSchedules()).toEqual(await store.listDriftSchedules());
    expect(await memory.listDriftRuns("d1")).toEqual(await store.listDriftRuns("d1"));
    expect(await store.listDriftRuns()).toHaveLength(1);
    expect(await store.deleteDriftSchedule("d1")).toBe(true);
    expect(await store.listDriftRuns()).toEqual([]);
    expect(await store.deleteWinnerRule("w1")).toBe(true);
  });
});
