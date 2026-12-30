/**
 * Node-only SQLite binding for `SqlAuthStore`.
 *
 * This is the one module that knows about `node:sqlite`, and it is imported
 * lazily by the runtime, so the portable auth code and the Worker bundle never
 * reference it. Use `:memory:` for throwaway runs.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SqlAuthStore, type SqlExecutor, type SqlValue } from "../sql-store";

export function openSqliteAuthStore(path: string): SqlAuthStore & { close(): void } {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON");
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");

  const executor: SqlExecutor = {
    run(sql: string, params: readonly SqlValue[] = []): number {
      const result = db.prepare(sql).run(...params);
      return Number(result.changes);
    },
    all<T>(sql: string, params: readonly SqlValue[] = []): T[] {
      return db.prepare(sql).all(...params) as unknown as T[];
    },
    get<T>(sql: string, params: readonly SqlValue[] = []): T | null {
      return (db.prepare(sql).get(...params) ?? null) as T | null;
    },
  };

  return Object.assign(new SqlAuthStore(executor), { close: () => db.close() });
}
