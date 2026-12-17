"use client";

/**
 * Session plumbing: sign in, sign out, silent bootstrap, and the single-flight
 * refresh that the API client calls on a 401.
 *
 * The refresh token is an httpOnly cookie, so this module never sees it. It
 * only turns "the cookie is still good" into an access token in memory.
 */
import { adminSessionSchema, type AdminSession } from "./schemas";
import { clearAuthSession, getAccessToken, setAuthSession } from "./token-store";

const origin = process.env.NEXT_PUBLIC_API_BASE ?? "";

/**
 * Base URL of the Admin API. It lives here so `src/lib/api/client.ts` can use
 * the refresh below without the two modules importing each other in a cycle.
 */
export const ADMIN_BASE = `${origin}${process.env.NEXT_PUBLIC_ADMIN_BASE ?? "/admin/api"}`;

export class AuthRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "AuthRequestError";
  }
}

function messageFrom(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return null;
  const nested = (body as { error?: { message?: unknown } }).error?.message;
  if (typeof nested === "string") return nested;
  const direct = (body as { message?: unknown }).message;
  return typeof direct === "string" ? direct : null;
}

/** Cookie-authenticated writes carry the custom header the gateway requires. */
function authPost(path: string, body?: unknown): Promise<Response> {
  return fetch(`${ADMIN_BASE}${path}`, {
    method: "POST",
    credentials: "same-origin",
    headers:
      body === undefined
        ? { Accept: "application/json", "x-mr-csrf": "1" }
        : { "Content-Type": "application/json", Accept: "application/json", "x-mr-csrf": "1" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function asSession(body: unknown): AdminSession {
  const parsed = adminSessionSchema.safeParse(body);
  if (!parsed.success) throw new AuthRequestError("The gateway returned an unexpected session.", 502);
  return parsed.data;
}

let refreshInFlight: Promise<string | null> | null = null;

/**
 * Exchange the refresh cookie for a new access token.
 *
 * Single-flight: a screen that fires five requests at once with an expired
 * token produces one refresh, not five. Five would each rotate the token and
 * the second one would look like theft, revoking the whole family.
 */
export function refreshAccessToken(): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight;

  const run = (async (): Promise<string | null> => {
    try {
      const response = await authPost("/auth/refresh");
      if (!response.ok) {
        clearAuthSession();
        return null;
      }
      const session = asSession(await response.json());
      setAuthSession(session);
      return session.accessToken;
    } catch {
      clearAuthSession();
      return null;
    }
  })();

  refreshInFlight = run.finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

let bootstrapInFlight: Promise<void> | null = null;

/**
 * Silent bootstrap: one refresh attempt per page load when there is no token
 * in memory (a reload, a fresh tab). Failure is normal and never navigates.
 */
export function bootstrapSession(): Promise<void> {
  if (getAccessToken()) return Promise.resolve();
  if (bootstrapInFlight) return bootstrapInFlight;

  bootstrapInFlight = refreshAccessToken()
    .then(() => undefined)
    .finally(() => {
      bootstrapInFlight = null;
    });
  return bootstrapInFlight;
}

export async function signIn(input: { email: string; password: string }): Promise<AdminSession> {
  let response: Response;
  try {
    response = await authPost("/auth/login", input);
  } catch {
    throw new AuthRequestError("Can't reach the gateway.", 0);
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new AuthRequestError(messageFrom(body) ?? "That email and password do not match.", response.status);
  }
  const session = asSession(body);
  setAuthSession(session);
  return session;
}

/** Revoke the family server-side, then forget the token either way. */
export async function signOut(): Promise<void> {
  try {
    await authPost("/auth/logout");
  } catch {
    // The cookie may already be gone; clearing memory is still required.
  }
  clearAuthSession();
}

/** Only same-origin absolute paths are accepted as a post-login destination. */
export function safeNextPath(search: string): string {
  const next = new URLSearchParams(search).get("next") ?? "";
  // Allow paths under /dashboard/ as well as root paths.
  return (next.startsWith("/") && !next.startsWith("//")) ? next : "/dashboard";
}

/** Where to send the browser when the session is missing or expired. */
export function loginHref(pathname: string, search = ""): string {
  return `/control?next=${encodeURIComponent(`${pathname}${search}`)}`;
}
