/**
 * D1 half of benchmark storage. The SQL store is portable; this file only
 * adapts Cloudflare's prepared-statement API to the tiny executor it expects.
 * Keeping the adapter separate means `SqlBenchStore` stays testable without a
 * Worker binding, and the Worker bundle never imports `node:sqlite`.
 */
import { SqlBenchStore, type BenchSqlExecutor, type BenchSqlValue } from "./sql";

interface D1Result<T> {
  success?: boolean;
  results?: T[];
  meta?: { changes?: number };
}

interface D1Statement {
  bind(...params: BenchSqlValue[]): D1Statement;
  run(): Promise<D1Result<unknown>>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
}

/** The subset of a D1Database binding that the store uses. */
export interface D1Like {
  prepare(sql: string): D1Statement;
}

export function d1BenchExecutor(db: D1Like): BenchSqlExecutor {
  return {
    async run(sql: string, params: readonly BenchSqlValue[] = []): Promise<number> {
      const result = await db.prepare(sql).bind(...params).run();
      return Number(result.meta?.changes ?? 0);
    },
    async all<T>(sql: string, params: readonly BenchSqlValue[] = []): Promise<T[]> {
      const result = await db.prepare(sql).bind(...params).all<T>();
      return Array.isArray(result.results) ? result.results : [];
    },
    async get<T>(sql: string, params: readonly BenchSqlValue[] = []): Promise<T | null> {
      return (await db.prepare(sql).bind(...params).first<T>()) ?? null;
    },
  };
}

export function openD1BenchStore(db: D1Like): SqlBenchStore {
  return new SqlBenchStore(d1BenchExecutor(db));
}
