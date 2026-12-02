/**
 * Auth tables. Additive and idempotent, in the same SQLite-compatible dialect
 * as the rest of the schema, so one runner can apply them on Node and D1.
 *
 * - `admin_users`: one row per human. The password hash carries its own
 *   parameters; there is no plaintext anywhere.
 * - `refresh_tokens`: opaque token hashes only. Rows are never deleted, because
 *   a reused token has to stay recognisable to revoke its family.
 */
export const AUTH_MIGRATIONS: readonly { id: string; statements: readonly string[] }[] = [
  {
    id: "0003_auth",
    statements: [
      `CREATE TABLE IF NOT EXISTS admin_users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        disabled_at INTEGER
      )`,
      `CREATE TABLE IF NOT EXISTS refresh_tokens (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        family_id TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        rotated_from TEXT,
        revoked_at INTEGER,
        FOREIGN KEY (user_id) REFERENCES admin_users(id) ON DELETE CASCADE
      )`,
      `CREATE INDEX IF NOT EXISTS idx_refresh_tokens_family ON refresh_tokens(family_id)`,
      `CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(user_id)`,
    ],
  },
];

export function authMigrationStatements(): string[] {
  return AUTH_MIGRATIONS.flatMap((migration) => [...migration.statements]);
}
