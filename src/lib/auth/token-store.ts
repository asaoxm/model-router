"use client";

/**
 * The access token lives in memory only.
 *
 * Never localStorage or sessionStorage: a token there survives a tab close and
 * is readable by any script on the page. A full reload falls back to the
 * refresh cookie (see `bootstrapSession`), which the browser can protect with
 * `HttpOnly`.
 */
import { useSyncExternalStore } from "react";
import type { AuthUser } from "./schemas";

export interface AuthSnapshot {
  token: string | null;
  expiresAt: number;
  user: AuthUser | null;
  /** True once a bootstrap or sign-in attempt has finished, either way. */
  ready: boolean;
}

/** Stable identity for the server render and the first hydration pass. */
const ANONYMOUS: AuthSnapshot = { token: null, expiresAt: 0, user: null, ready: false };

/** Refresh slightly before the server would reject the token. */
export const EXPIRY_MARGIN_MS = 30_000;

let snapshot: AuthSnapshot = ANONYMOUS;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function getAuthSnapshot(): AuthSnapshot {
  return snapshot;
}

export function subscribeAuth(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The bearer value to send, or null when it is missing or about to expire. */
export function getAccessToken(now = Date.now()): string | null {
  return snapshot.token !== null && snapshot.expiresAt - EXPIRY_MARGIN_MS > now ? snapshot.token : null;
}

export function setAuthSession(input: { accessToken: string; expiresAt: number; user: AuthUser }): void {
  snapshot = {
    token: input.accessToken,
    expiresAt: input.expiresAt,
    user: input.user,
    ready: true,
  };
  emit();
}

export function clearAuthSession(): void {
  snapshot = { ...ANONYMOUS, ready: true };
  emit();
}

/** Subscribe a component to the in-memory session (account menu, tests). */
export function useAuthSnapshot(): AuthSnapshot {
  return useSyncExternalStore(subscribeAuth, getAuthSnapshot, () => ANONYMOUS);
}
