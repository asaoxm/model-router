/**
 * Refresh tokens: opaque 256-bit secrets, stored only as SHA-256 hashes.
 *
 * Rotation is mandatory. Presenting a token that was already rotated is treated
 * as theft: the whole family is revoked, so the attacker and the victim both
 * have to sign in again. This is the standard reuse-detection pattern and it
 * needs no plaintext storage anywhere.
 */
import { AuthError } from "./tokens";

export const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1_000;
export const REFRESH_TOKEN_BYTES = 32;
/** Guard against a clock or data bug extending a session forever. */
export const MAX_REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1_000;

export interface RefreshRecord {
  id: string;
  userId: string;
  familyId: string;
  /** SHA-256 of the plaintext token. The plaintext is never stored. */
  tokenHash: string;
  createdAt: number;
  expiresAt: number;
  rotatedFrom: string | null;
  revokedAt: number | null;
}

export interface RefreshStore {
  insert(record: RefreshRecord): Promise<void>;
  findByHash(tokenHash: string): Promise<RefreshRecord | null>;
  /**
   * Atomically mark an active token revoked. Returns false when it was already
   * revoked, which is how two concurrent refreshes are resolved without a lock.
   */
  revokeIfActive(id: string, at: number): Promise<boolean>;
  revokeFamily(familyId: string, at: number): Promise<number>;
}

const encoder = new TextEncoder();

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function generateRefreshToken(): string {
  const bytes = new Uint8Array(REFRESH_TOKEN_BYTES);
  crypto.getRandomValues(bytes);
  return base64Url(bytes);
}

export function generateId(prefix: string): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `${prefix}_${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

export async function hashRefreshToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(token));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface IssuedRefresh {
  token: string;
  record: RefreshRecord;
}

export async function issueRefreshToken(
  store: RefreshStore,
  input: { userId: string; now: number; familyId?: string; rotatedFrom?: string | null; ttlMs?: number },
): Promise<IssuedRefresh> {
  if (!input.userId) throw new AuthError("invalid_credentials", "A user is required.", 400);
  const ttl = Math.min(input.ttlMs ?? REFRESH_TTL_MS, MAX_REFRESH_TTL_MS);
  const token = generateRefreshToken();
  const record: RefreshRecord = {
    id: generateId("rt"),
    userId: input.userId,
    familyId: input.familyId ?? generateId("fam"),
    tokenHash: await hashRefreshToken(token),
    createdAt: input.now,
    expiresAt: input.now + ttl,
    rotatedFrom: input.rotatedFrom ?? null,
    revokedAt: null,
  };
  await store.insert(record);
  return { token, record };
}

/**
 * Exchange a refresh token for a new pair. The old token is revoked first, in
 * the store, so a replay loses the race deterministically.
 */
export async function rotateRefreshToken(
  store: RefreshStore,
  token: string | null | undefined,
  now: number,
  options: { ttlMs?: number } = {},
): Promise<IssuedRefresh> {
  if (!token) throw new AuthError("invalid_refresh", "No refresh token was presented.");
  const record = await store.findByHash(await hashRefreshToken(token));
  if (!record) throw new AuthError("invalid_refresh", "The refresh token is not recognised.");

  if (record.revokedAt !== null) {
    await store.revokeFamily(record.familyId, now);
    throw new AuthError("refresh_reuse", "This session was already used. Sign in again.", 401);
  }
  if (record.expiresAt <= now) {
    await store.revokeFamily(record.familyId, now);
    throw new AuthError("refresh_expired", "Your session expired. Sign in again.", 401);
  }

  const claimed = await store.revokeIfActive(record.id, now);
  if (!claimed) {
    await store.revokeFamily(record.familyId, now);
    throw new AuthError("refresh_reuse", "This session was already used. Sign in again.", 401);
  }

  return issueRefreshToken(store, {
    userId: record.userId,
    now,
    familyId: record.familyId,
    rotatedFrom: record.id,
    ...(options.ttlMs !== undefined ? { ttlMs: options.ttlMs } : {}),
  });
}

/** Logout: revoke every token descended from this one. Idempotent. */
export async function revokeRefreshFamily(
  store: RefreshStore,
  token: string | null | undefined,
  now: number,
): Promise<number> {
  if (!token) return 0;
  const record = await store.findByHash(await hashRefreshToken(token));
  if (!record) return 0;
  return store.revokeFamily(record.familyId, now);
}
