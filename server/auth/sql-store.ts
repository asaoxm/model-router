/**
 * SQL implementation of `AuthStore`.
 *
 * It talks to a tiny executor instead of a driver, so the exact same queries
 * run on `node:sqlite` locally and on D1 in a Worker. Statements use `?`
 * placeholders only; no value is ever interpolated into SQL.
 */
import { authMigrationStatements } from "./migrations";
import type { RefreshRecord } from "./refresh";
import { normaliseEmail, type AdminUser, type AuthStore } from "./store";
import type { Role } from "./tokens";

export type SqlValue = string | number | null;

export interface SqlExecutor {
  /** Execute a write and return the number of changed rows. */
  run(sql: string, params?: readonly SqlValue[]): Promise<number> | number;
  all<T>(sql: string, params?: readonly SqlValue[]): Promise<T[]> | T[];
  get<T>(sql: string, params?: readonly SqlValue[]): Promise<T | null> | T | null;
}

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  role: string;
  created_at: number;
  updated_at: number;
  disabled_at: number | null;
}

interface RefreshRow {
  id: string;
  user_id: string;
  family_id: string;
  token_hash: string;
  created_at: number;
  expires_at: number;
  rotated_from: string | null;
  revoked_at: number | null;
}

const SELECT_USER = "SELECT id, email, password_hash, role, created_at, updated_at, disabled_at FROM admin_users";

export class SqlAuthStore implements AuthStore {
  constructor(private readonly db: SqlExecutor) {}

  /** Idempotent: every statement is `IF NOT EXISTS`. */
  async migrate(): Promise<void> {
    for (const statement of authMigrationStatements()) await this.db.run(statement);
  }

  async findUserByEmail(email: string): Promise<AdminUser | null> {
    const row = await this.db.get<UserRow>(`${SELECT_USER} WHERE email = ?`, [normaliseEmail(email)]);
    return row ? toUser(row) : null;
  }

  async getUser(id: string): Promise<AdminUser | null> {
    const row = await this.db.get<UserRow>(`${SELECT_USER} WHERE id = ?`, [id]);
    return row ? toUser(row) : null;
  }

  async upsertUser(input: { email: string; passwordHash: string; role: Role; now: number }): Promise<{ user: AdminUser; created: boolean }> {
    const email = normaliseEmail(input.email);
    const existing = await this.findUserByEmail(email);
    if (existing) {
      await this.db.run("UPDATE admin_users SET password_hash = ?, role = ?, updated_at = ?, disabled_at = NULL WHERE id = ?", [
        input.passwordHash,
        input.role,
        input.now,
        existing.id,
      ]);
      return { user: { ...existing, passwordHash: input.passwordHash, role: input.role, updatedAt: input.now, disabledAt: null }, created: false };
    }
    const id = `usr_${randomId()}`;
    await this.db.run(
      "INSERT INTO admin_users (id, email, password_hash, role, created_at, updated_at, disabled_at) VALUES (?, ?, ?, ?, ?, ?, NULL)",
      [id, email, input.passwordHash, input.role, input.now, input.now],
    );
    return {
      user: { id, email, passwordHash: input.passwordHash, role: input.role, createdAt: input.now, updatedAt: input.now, disabledAt: null },
      created: true,
    };
  }

  async updatePasswordHash(id: string, passwordHash: string, at: number): Promise<void> {
    await this.db.run("UPDATE admin_users SET password_hash = ?, updated_at = ? WHERE id = ?", [passwordHash, at, id]);
  }

  async disableUser(id: string, at: number): Promise<void> {
    await this.db.run("UPDATE admin_users SET disabled_at = ?, updated_at = ? WHERE id = ?", [at, at, id]);
  }

  async countUsers(): Promise<number> {
    const row = await this.db.get<{ total: number }>("SELECT COUNT(*) AS total FROM admin_users");
    return Number(row?.total ?? 0);
  }

  async insert(record: RefreshRecord): Promise<void> {
    await this.db.run(
      `INSERT INTO refresh_tokens (id, user_id, family_id, token_hash, created_at, expires_at, rotated_from, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [record.id, record.userId, record.familyId, record.tokenHash, record.createdAt, record.expiresAt, record.rotatedFrom, record.revokedAt],
    );
  }

  async findByHash(tokenHash: string): Promise<RefreshRecord | null> {
    const row = await this.db.get<RefreshRow>(
      "SELECT id, user_id, family_id, token_hash, created_at, expires_at, rotated_from, revoked_at FROM refresh_tokens WHERE token_hash = ?",
      [tokenHash],
    );
    return row ? toRefresh(row) : null;
  }

  async revokeIfActive(id: string, at: number): Promise<boolean> {
    const changed = await this.db.run("UPDATE refresh_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", [at, id]);
    return changed > 0;
  }

  async revokeFamily(familyId: string, at: number): Promise<number> {
    return this.db.run("UPDATE refresh_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL", [at, familyId]);
  }
}

function toUser(row: UserRow): AdminUser {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    role: row.role === "admin" ? "admin" : "member",
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    disabledAt: row.disabled_at === null ? null : Number(row.disabled_at),
  };
}

function toRefresh(row: RefreshRow): RefreshRecord {
  return {
    id: row.id,
    userId: row.user_id,
    familyId: row.family_id,
    tokenHash: row.token_hash,
    createdAt: Number(row.created_at),
    expiresAt: Number(row.expires_at),
    rotatedFrom: row.rotated_from,
    revokedAt: row.revoked_at === null ? null : Number(row.revoked_at),
  };
}

function randomId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
