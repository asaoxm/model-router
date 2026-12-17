/**
 * D1 half of auth storage. The SQL store is portable; this file adapts
 * Cloudflare's prepared-statement binding to the executor `SqlAuthStore`
 * expects, so Worker bundles never import `node:sqlite`.
 */
import type { D1Like } from "../bench/core/d1";
import { SqlAuthStore, type SqlExecutor, type SqlValue } from "./sql-store";

export function d1AuthExecutor(db: D1Like): SqlExecutor {
  return {
    async run(sql: string, params: readonly SqlValue[] = []): Promise<number> {
      const result = await db.prepare(sql).bind(...params).run();
      return Number(result.meta?.changes ?? 0);
    },
    async all<T>(sql: string, params: readonly SqlValue[] = []): Promise<T[]> {
      const result = await db.prepare(sql).bind(...params).all<T>();
      return Array.isArray(result.results) ? result.results : [];
    },
    async get<T>(sql: string, params: readonly SqlValue[] = []): Promise<T | null> {
      return (await db.prepare(sql).bind(...params).first<T>()) ?? null;
    },
  };
}

export function openD1AuthStore(db: D1Like): SqlAuthStore {
  return new SqlAuthStore(d1AuthExecutor(db));
}
