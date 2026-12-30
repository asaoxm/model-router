/**
 * Create or reset an admin console account in the local SQLite store.
 *
 *   npm run auth:create-user -- --email you@example.com --password-stdin < secret.txt
 *
 * The password is only ever read from stdin (or `AUTH_PASSWORD`), never from
 * argv, so it does not land in shell history or a process list. Nothing secret
 * is printed: the output is the account id, email, role and whether it was new.
 */
import { hashPassword } from "../server/auth/password";
import { openSqliteAuthStore } from "../server/auth/local/sqlite";
import { normaliseEmail } from "../server/auth/store";
import path from "node:path";

function fail(message: string): never {
  console.error(`auth:create-user: ${message}`);
  process.exit(1);
}

function flag(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? argv[index + 1] : undefined;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, "");
}

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log("usage: npm run auth:create-user -- --email <email> [--role admin|member] [--db <path>] --password-stdin\n       npm run auth:create-user -- --email <email> --disable");
  process.exit(0);
}
if (flag(argv, "password")) fail("passwords on the command line are refused; use --password-stdin or AUTH_PASSWORD");

const email = normaliseEmail(flag(argv, "email") ?? process.env.AUTH_EMAIL ?? "");
if (!email.includes("@")) fail("--email is required");

if (argv.includes("--disable")) {
  const accounts = openSqliteAuthStore(path.resolve(flag(argv, "db") ?? (process.env.AUTH_DB_PATH || "data/auth.db")));
  await accounts.migrate();
  const account = await accounts.findUserByEmail(email);
  if (!account) fail("no account with that address");
  await accounts.disableUser(account.id, Date.now());
  console.log("Account disabled. It can no longer sign in. Saved tasks stay until you run guide:data -- --delete.");
  process.exit(0);
}

const role = flag(argv, "role") ?? "admin";
if (role !== "admin" && role !== "member") fail("--role must be admin or member");

const pepper = process.env.PASSWORD_PEPPER;
if (!pepper) fail("PASSWORD_PEPPER is required and must match the server's value");

const iterations = Number(process.env.PASSWORD_ITERATIONS ?? 600_000);
const password = argv.includes("--password-stdin") ? await readStdin() : (process.env.AUTH_PASSWORD ?? "");
if (!password) fail("provide the password on stdin with --password-stdin (or set AUTH_PASSWORD)");

const dbPath = path.resolve(flag(argv, "db") ?? (process.env.AUTH_DB_PATH || "data/auth.db"));
const store = openSqliteAuthStore(dbPath);
await store.migrate();

const passwordHash = await hashPassword(password, pepper, { iterations });
const { user, created } = await store.upsertUser({ email, passwordHash, role, now: Date.now() });

console.log(JSON.stringify({ id: user.id, email: user.email, role: user.role, created, dbPath }, null, 2));
console.log(created ? "Account created. Sign in at /control." : "Password and role updated.");
