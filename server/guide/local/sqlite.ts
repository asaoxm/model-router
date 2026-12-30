/** Opens the guide's own database file. Node only; imported lazily by the runtime. */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SqlExecutor, SqlValue } from "../../auth/sql-store";
import { GuideStore } from "../store";

export function openSqliteGuideStore(path: string): GuideStore & { close(): void } {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // Deleted text is overwritten, not just unlinked. No write-ahead log: it would keep a second copy, and it does
  // not work on a Windows drive under WSL.
  db.exec("PRAGMA secure_delete = ON; PRAGMA journal_mode = DELETE; PRAGMA busy_timeout = 5000");
  const executor: SqlExecutor = {
    run: (sql: string, params: readonly SqlValue[] = []) => Number(db.prepare(sql).run(...params).changes),
    all: <T>(sql: string, params: readonly SqlValue[] = []) => db.prepare(sql).all(...params) as unknown as T[],
    get: <T>(sql: string, params: readonly SqlValue[] = []) => (db.prepare(sql).get(...params) ?? null) as T | null,
  };
  return Object.assign(new GuideStore(executor), { close: () => db.close() });
}
