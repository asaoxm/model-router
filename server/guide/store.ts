/**
 * Tasks that people let us keep for the study, in a database of their own (decision 0055).
 * Nothing is written for someone who has not agreed; the check is in the same statement as the write.
 */
import type { SqlExecutor } from "../auth/sql-store";
import type { GuideConsent, GuideOutcome, GuideTaskInput, SavedGuideTask } from "../../src/lib/api/schemas";

/** Raise this when the consent text changes in meaning, so everyone is asked again. */
export const CONSENT_VERSION = 1;
export const MAX_TASKS_PER_USER = 2_000;

const TABLES = [
  `CREATE TABLE IF NOT EXISTS guide_consents (user_id TEXT PRIMARY KEY, agreed INTEGER NOT NULL, version INTEGER NOT NULL, at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS guide_tasks (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    consent_version INTEGER NOT NULL,
    data TEXT NOT NULL,
    outcome TEXT,
    used_model TEXT,
    PRIMARY KEY (user_id, id)
  )`,
];

interface TaskRow { id: string; created_at: number; updated_at: number; data: string; outcome: string | null; used_model: string | null }

export class GuideStore {
  constructor(private readonly db: SqlExecutor) {}

  async migrate(): Promise<void> {
    for (const statement of TABLES) await this.db.run(statement);
  }

  async consent(userId: string): Promise<GuideConsent | null> {
    const row = await this.db.get<{ agreed: number; version: number; at: number }>("SELECT agreed, version, at FROM guide_consents WHERE user_id = ?", [userId]);
    // A choice about an older text no longer counts, so nothing is saved until the person chooses again.
    return row && Number(row.version) === CONSENT_VERSION ? { agreed: Number(row.agreed) === 1, at: Number(row.at) } : null;
  }

  async setConsent(userId: string, agreed: boolean, now: number): Promise<void> {
    await this.db.run(
      `INSERT INTO guide_consents (user_id, agreed, version, at) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET agreed = excluded.agreed, version = excluded.version, at = excluded.at`,
      [userId, agreed ? 1 : 0, CONSENT_VERSION, now],
    );
  }

  /** Saves or replaces one task. False when the person has not agreed, or has reached the limit. */
  async save(userId: string, id: string, task: GuideTaskInput, now: number): Promise<boolean> {
    return await this.db.run(
      `INSERT INTO guide_tasks (user_id, id, created_at, updated_at, consent_version, data)
       SELECT ?, ?, ?, ?, version, ? FROM guide_consents
       WHERE user_id = ? AND agreed = 1 AND version = ?
         AND (SELECT COUNT(*) FROM guide_tasks WHERE user_id = ? AND id <> ?) < ?
       ON CONFLICT(user_id, id) DO UPDATE SET updated_at = excluded.updated_at, consent_version = excluded.consent_version, data = excluded.data`,
      [userId, id, now, now, JSON.stringify(task), userId, CONSENT_VERSION, userId, id, MAX_TASKS_PER_USER],
    ) > 0;
  }

  async saveOutcome(userId: string, id: string, result: GuideOutcome, now: number): Promise<boolean> {
    return await this.db.run(
      `UPDATE guide_tasks SET outcome = ?, used_model = ?, updated_at = ? WHERE user_id = ? AND id = ?
         AND EXISTS (SELECT 1 FROM guide_consents WHERE user_id = ? AND agreed = 1 AND version = ?)`,
      [result.outcome, result.used, now, userId, id, userId, CONSENT_VERSION],
    ) > 0;
  }

  async list(userId: string): Promise<SavedGuideTask[]> {
    const rows = await this.db.all<TaskRow>("SELECT id, created_at, updated_at, data, outcome, used_model FROM guide_tasks WHERE user_id = ? ORDER BY created_at DESC, id", [userId]);
    return rows.map((row) => ({
      ...(JSON.parse(row.data) as GuideTaskInput), id: row.id, createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
      outcome: row.outcome as SavedGuideTask["outcome"], used: row.used_model,
    }));
  }

  async count(userId: string): Promise<number> {
    return Number((await this.db.get<{ total: number }>("SELECT COUNT(*) AS total FROM guide_tasks WHERE user_id = ?", [userId]))?.total ?? 0);
  }

  async clear(userId: string): Promise<number> {
    return this.db.run("DELETE FROM guide_tasks WHERE user_id = ?", [userId]);
  }
}
