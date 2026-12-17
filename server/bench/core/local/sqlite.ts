/**
 * Node-only SQLite binding for `SqlBenchStore`.
 *
 * This is the only bench module that knows about `node:sqlite`. It is imported
 * lazily by the runtime, so the portable store and the Worker bundle never
 * reference it. Use `:memory:` for throwaway runs.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SqlBenchStore, type BenchSqlExecutor, type BenchSqlValue } from "../sql";

export function openSqliteBenchStore(path: string): SqlBenchStore & { close(): void } {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON");
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");

  const executor: BenchSqlExecutor = {
    run(sql: string, params: readonly BenchSqlValue[] = []): number {
      const result = db.prepare(sql).run(...params);
      return Number(result.changes);
    },
    all<T>(sql: string, params: readonly BenchSqlValue[] = []): T[] {
      return db.prepare(sql).all(...params) as unknown as T[];
    },
    get<T>(sql: string, params: readonly BenchSqlValue[] = []): T | null {
      return (db.prepare(sql).get(...params) ?? null) as T | null;
    },
  };

  return Object.assign(new SqlBenchStore(executor), { close: () => db.close() });
}

/**
 * D1-shaped adapter for the Worker. D1's API is async and returns
 * `{ results }`, so it plugs into the same executor without touching the store.
 */
export interface D1LikeStatement {
  bind(...values: BenchSqlValue[]): D1LikeStatement;
  all<T>(): Promise<{ results?: T[] }>;
  first<T>(): Promise<T | null>;
  run(): Promise<{ meta?: { changes?: number } }>;
}

export interface D1LikeDatabase {
  prepare(sql: string): D1LikeStatement;
}

export function d1BenchExecutor(db: D1LikeDatabase): BenchSqlExecutor {
  return {
    async run(sql, params = []) {
      const result = await db.prepare(sql).bind(...params).run();
      return Number(result.meta?.changes ?? 0);
    },
    async all<T>(sql: string, params: readonly BenchSqlValue[] = []) {
      const result = await db.prepare(sql).bind(...params).all<T>();
      return result.results ?? [];
    },
    async get<T>(sql: string, params: readonly BenchSqlValue[] = []) {
      return (await db.prepare(sql).bind(...params).first<T>()) ?? null;
    },
  };
}
