import { describe, expect, it } from "vitest";
import type { D1Like } from "../bench/core/d1";
import { d1AuthExecutor, openD1AuthStore } from "./d1";
import { authMigrationStatements } from "./migrations";
import { SqlAuthStore, type SqlValue } from "./sql-store";

interface Call {
  sql: string;
  params: readonly SqlValue[];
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
        bind(...params: SqlValue[]) {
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

describe("D1 auth executor", () => {
  it("returns the changed row count from run", async () => {
    const db = fakeD1({ changes: 2 });
    const executor = d1AuthExecutor(db);
    await expect(executor.run("UPDATE admin_users SET role = ?", ["admin"])).resolves.toBe(2);
    expect(db.calls[0]).toEqual({ sql: "UPDATE admin_users SET role = ?", params: ["admin"] });
  });

  it("passes parameters through bind and reads results", async () => {
    const db = fakeD1({ rows: [{ id: "u1" }], first: { id: "u2" } });
    const executor = d1AuthExecutor(db);
    await expect(executor.all("SELECT * FROM admin_users WHERE id = ?", ["u1"])).resolves.toEqual([{ id: "u1" }]);
    await expect(executor.get("SELECT * FROM admin_users WHERE id = ?", ["u2"])).resolves.toEqual({ id: "u2" });
    expect(db.calls.map((call) => call.params)).toEqual([["u1"], ["u2"]]);
  });

  it("returns null when first finds nothing", async () => {
    const executor = d1AuthExecutor(fakeD1({ first: null }));
    await expect(executor.get("SELECT 1")).resolves.toBeNull();
  });

  it("opens SqlAuthStore over D1 and runs auth migrations", async () => {
    const db = fakeD1();
    const store = openD1AuthStore(db);
    expect(store).toBeInstanceOf(SqlAuthStore);
    await store.migrate();
    expect(db.calls.map((call) => call.sql)).toEqual(authMigrationStatements());
  });
});
