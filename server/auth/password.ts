/**
 * Password hashing: PBKDF2-SHA256 over Web Crypto.
 *
 * Portable by construction — no `node:*`, no native bindings — so the same code
 * runs on Workers and on Node. The parameters live in the hash string, which
 * lets a login rehash behind the scenes when the cost target moves up.
 *
 * A pepper is mixed into the salt (never stored). Losing the pepper invalidates
 * every hash, which is the point: a leaked database alone is not enough.
 */

const encoder = new TextEncoder();

/** OWASP's 2023 guidance for PBKDF2-SHA256. */
export const DEFAULT_ITERATIONS = 600_000;
/** Below this a stored hash is treated as weak and rehashed on next login. */
export const MIN_ACCEPTED_ITERATIONS = 210_000;
/** Cloudflare Workers Web Crypto PBKDF2 caps iterations at 100,000. */
export const MIN_WORKER_ITERATIONS = 100_000;
/** Refuse absurd input before spending CPU on it. */
export const MAX_PASSWORD_BYTES = 1_024;
export const SALT_BYTES = 16;

export type PasswordAlgorithm = "pbkdf2-sha256";

export interface PasswordHash {
  algorithm: PasswordAlgorithm;
  iterations: number;
  salt: Uint8Array;
  hash: Uint8Array;
}

export type PasswordProblem = "empty" | "too_long" | "malformed" | "unsupported_algorithm" | "weak_parameters";

export interface VerifyResult {
  ok: boolean;
  /** The stored hash uses outdated parameters and should be replaced. */
  needsRehash: boolean;
  /** Parsed parameters, for logging the cost actually used. Never log the hash. */
  iterations: number | null;
  problem: PasswordProblem | null;
}

export class PasswordError extends Error {
  constructor(
    readonly problem: PasswordProblem,
    message: string,
  ) {
    super(message);
    this.name = "PasswordError";
  }
}

/** Base64url without padding, the format used inside the hash string. */
export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(text: string): Uint8Array {
  const standard = text.replace(/-/g, "+").replace(/_/g, "/");
  const padded = standard.padEnd(Math.ceil(standard.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Compare two byte strings without early exit. */
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index++) diff |= a[index]! ^ b[index]!;
  return diff === 0;
}

export async function derivePasswordHash(
  password: string,
  salt: Uint8Array,
  pepper: string,
  iterations: number,
): Promise<Uint8Array> {
  // Copy into a fresh ArrayBuffer-backed view: Web Crypto's `BufferSource`
  // rejects a possibly-shared backing store under strict TypeScript.
  const material = new Uint8Array(concat(encoder.encode(pepper), salt));
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: material, iterations },
    key,
    256,
  );
  return new Uint8Array(bits);
}

export function assertPasswordAcceptable(password: string): void {
  if (password.length === 0) throw new PasswordError("empty", "A password is required.");
  if (encoder.encode(password).length > MAX_PASSWORD_BYTES) {
    throw new PasswordError("too_long", `Passwords may be at most ${MAX_PASSWORD_BYTES} bytes.`);
  }
}

/**
 * `pbkdf2-sha256$<iterations>$<salt>$<hash>`
 *
 * The algorithm and cost travel with the hash so verifying never guesses and a
 * future upgrade can rehash without a migration.
 */
export async function hashPassword(
  password: string,
  pepper: string,
  options: { iterations?: number; minIterations?: number } = {},
): Promise<string> {
  assertPasswordAcceptable(password);
  const iterations = options.iterations ?? DEFAULT_ITERATIONS;
  const minIterations = options.minIterations ?? MIN_ACCEPTED_ITERATIONS;
  if (!Number.isInteger(iterations) || iterations < minIterations) {
    throw new PasswordError("weak_parameters", `Iterations must be at least ${minIterations}.`);
  }
  const salt = randomBytes(SALT_BYTES);
  const hash = await derivePasswordHash(password, salt, pepper, iterations);
  return `pbkdf2-sha256$${iterations}$${toBase64Url(salt)}$${toBase64Url(hash)}`;
}

export function parsePasswordHash(stored: string): PasswordHash | null {
  const parts = stored.split("$");
  if (parts.length !== 4) return null;
  const [algorithm, iterationText, saltText, hashText] = parts as [string, string, string, string];
  if (algorithm !== "pbkdf2-sha256") return null;
  const iterations = Number(iterationText);
  if (!Number.isInteger(iterations) || iterations <= 0) return null;
  try {
    const salt = fromBase64Url(saltText);
    const hash = fromBase64Url(hashText);
    if (salt.length === 0 || hash.length !== 32) return null;
    return { algorithm, iterations, salt, hash };
  } catch {
    return null;
  }
}

export async function verifyPassword(
  password: string,
  stored: string,
  pepper: string,
  options: { targetIterations?: number; minIterations?: number } = {},
): Promise<VerifyResult> {
  const target = options.targetIterations ?? DEFAULT_ITERATIONS;
  const minIterations = options.minIterations ?? MIN_ACCEPTED_ITERATIONS;
  const parsed = parsePasswordHash(stored);
  if (!parsed) {
    // Still spend time so a malformed row is not distinguishable by timing.
    await derivePasswordHash(password, randomBytes(SALT_BYTES), pepper, Math.min(target, minIterations));
    return { ok: false, needsRehash: false, iterations: null, problem: "malformed" };
  }
  if (parsed.iterations < minIterations) {
    return { ok: false, needsRehash: true, iterations: parsed.iterations, problem: "weak_parameters" };
  }
  if (password.length === 0) {
    return { ok: false, needsRehash: false, iterations: parsed.iterations, problem: "empty" };
  }
  if (encoder.encode(password).length > MAX_PASSWORD_BYTES) {
    return { ok: false, needsRehash: false, iterations: parsed.iterations, problem: "too_long" };
  }
  const candidate = await derivePasswordHash(password, parsed.salt, pepper, parsed.iterations);
  const ok = timingSafeEqual(candidate, parsed.hash);
  return {
    ok,
    needsRehash: ok && parsed.iterations < target,
    iterations: parsed.iterations,
    problem: null,
  };
}
