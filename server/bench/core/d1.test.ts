import { describe, expect, it } from "vitest";
import { d1BenchExecutor, openD1BenchStore, type D1Like } from "./d1";
import { SqlBenchStore } from "./sql";
import { migrationStatements } from "./migrations";
import type { BenchSqlValue } from "./sql";

interface Call {
  sql: string;
  params: readonly BenchSqlValue[];
}

function fakeD1(overrides: {
  changes?: number;
  rows?: Record<string, unknown>[];
  first?: Record<string, unknown> | null;
} = {}): D1Like & { calls: Call[] } {
  const calls: Call[] = [];
  const db = {
    calls,
    prepare(sql: string) {
      const call: Call = { sql, params: [] };
      const statement = {
        bind(...params: BenchSqlValue[]) {
          call.params = params;
          calls.push(call);
          return statement;
        },
        run: async () => ({ success: true, meta: { changes: overrides.changes ?? 1 } }),
        all: async <T>() => ({ success: true, results: (overrides.rows ?? []) as T[] }),
        first: async <T>() => (overrides.first ?? null) as T | null,
      };
      return statement;
    },
  };
  return db;
}

describe("D1 bench executor", () => {
  it("returns the changed row count from run", async () => {
    const db = fakeD1({ changes: 3 });
    const executor = d1BenchExecutor(db);
    await expect(executor.run("UPDATE x SET y = ?", ["v"])).resolves.toBe(3);
    expect(db.calls[0]).toEqual({ sql: "UPDATE x SET y = ?", params: ["v"] });
  });

  it("passes parameters through bind and reads results", async () => {
    const db = fakeD1({ rows: [{ id: "a" }], first: { id: "b" } });
    const executor = d1BenchExecutor(db);
    await expect(executor.all("SELECT * FROM x WHERE id = ?", ["a"])).resolves.toEqual([{ id: "a" }]);
    await expect(executor.get("SELECT * FROM x WHERE id = ?", ["b"])).resolves.toEqual({ id: "b" });
    expect(db.calls.map((call) => call.params)).toEqual([["a"], ["b"]]);
  });

  it("returns null when first finds nothing", async () => {
    const executor = d1BenchExecutor(fakeD1({ first: null }));
    await expect(executor.get("SELECT 1")).resolves.toBeNull();
  });

  it("opens the same portable store over D1 and migrates it", async () => {
    const db = fakeD1();
    const store = openD1BenchStore(db);
    expect(store).toBeInstanceOf(SqlBenchStore);
    await store.migrate();
    expect(db.calls.map((call) => call.sql)).toEqual(migrationStatements());
  });
});
