/**
 * The saved guide tasks, for the owner. Prints counts only; text goes to a file you name.
 *
 *   npm run guide:data                                      how many people agreed, and how many tasks there are
 *   npm run guide:data -- --export /mnt/d/router-data/guide/tasks.jsonl    all tasks, without names or addresses
 *   npm run guide:data -- --delete friend@example.com       one person's tasks and choice, when they ask
 */
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openSqliteAuthStore } from "../server/auth/local/sqlite";

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : undefined;
const dbPath = path.resolve(process.env.GUIDE_DB_PATH || "data/guide.db");
if (!existsSync(dbPath)) { console.error(`guide:data: no saved tasks at ${dbPath}`); process.exit(1); }
const db = new DatabaseSync(dbPath);
db.exec("PRAGMA secure_delete = ON; PRAGMA busy_timeout = 5000");

if (argv.includes("--delete")) {
  const users = openSqliteAuthStore(path.resolve(process.env.AUTH_DB_PATH || "data/auth.db"));
  const user = await users.findUserByEmail(flag("delete") ?? "");
  if (!user) { console.error("guide:data: no account with that address"); process.exit(1); }
  const deleted = db.prepare("DELETE FROM guide_tasks WHERE user_id = ?").run(user.id).changes;
  db.prepare("DELETE FROM guide_consents WHERE user_id = ?").run(user.id);
  console.log(`Deleted ${deleted} tasks. They will be asked again before anything is saved.`);
} else if (argv.includes("--export")) {
  const target = flag("export");
  if (!target || existsSync(target)) { console.error("guide:data: name a new file after --export"); process.exit(1); }
  // Someone who stopped agreeing keeps their tasks until they delete them, but the study leaves them out.
  const rows = db.prepare(`SELECT t.* FROM guide_tasks t JOIN guide_consents c ON c.user_id = t.user_id AND c.agreed = 1 AND c.version = t.consent_version ORDER BY t.created_at`).all() as Array<Record<string, string | number | null>>;
  writeFileSync(target, rows.map((row) => `${JSON.stringify({
    person: createHash("sha256").update(String(row.user_id)).digest("hex").slice(0, 8),
    id: row.id, createdAt: row.created_at, outcome: row.outcome, used: row.used_model, ...JSON.parse(String(row.data)) as object,
  })}\n`).join(""), { mode: 0o600 });
  console.log(`Wrote ${rows.length} tasks to ${target}`);
} else {
  const { yes, no } = db.prepare("SELECT COALESCE(SUM(agreed = 1), 0) AS yes, COALESCE(SUM(agreed = 0), 0) AS no FROM guide_consents").get() as { yes: number; no: number };
  const tasks = db.prepare("SELECT COUNT(*) AS tasks, COUNT(outcome) AS answered FROM guide_tasks").get() as { tasks: number; answered: number };
  console.log(`Agreed: ${yes}. Declined: ${no}. Tasks saved: ${tasks.tasks}, with "Did it work?" answered for ${tasks.answered}.`);
}
