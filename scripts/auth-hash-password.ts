/**
 * Print a PBKDF2 hash in the format the server stores, for manual seeding or
 * troubleshooting.
 *
 *   printf '%s' 'my password' | npm run auth:hash-password
 *
 * Reads the password from stdin only, uses `PASSWORD_PEPPER`, and prints the
 * hash on stdout. The password itself is never echoed.
 */
import { hashPassword } from "../server/auth/password";

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8").replace(/\r?\n$/, "");
}

const pepper = process.env.PASSWORD_PEPPER;
if (!pepper) {
  console.error("auth:hash-password: PASSWORD_PEPPER is required");
  process.exit(1);
}

const password = await readStdin();
if (!password) {
  console.error("auth:hash-password: pipe the password on stdin");
  process.exit(1);
}

const iterations = Number(process.env.PASSWORD_ITERATIONS ?? 600_000);
console.log(await hashPassword(password, pepper, { iterations }));
