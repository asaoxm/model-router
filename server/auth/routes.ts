/**
 * Auth HTTP surface, mounted at `/admin/api/auth`.
 *
 * Access tokens travel in JSON and then in an `Authorization` header; the
 * refresh token is the only cookie. Cookie name rules follow the `__Host-`
 * prefix: HTTPS gets `__Host-mr_rt` (Secure, Path=/, no Domain), plain HTTP on
 * localhost gets `mr_rt`, because a browser rejects `__Host-` over HTTP.
 *
 * Cross-site posting is blocked twice: an `Origin` header that does not match
 * this host is refused outright, and a cookie-based state change with no
 * `Origin` must carry `x-mr-csrf: 1`. A CLI using a bearer token is unaffected.
 */
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import type { Clock } from "../core/clock";
import { isLoopbackHost, isRemote, onPublicHost } from "../gateway/caller";
import { DEMO_UNAVAILABLE, type DemoStatus } from "./demo";
import type { IssuedRefresh } from "./refresh";
import type { AuthService } from "./service";
import { AuthError, type AuthErrorCode } from "./tokens";

export const SECURE_REFRESH_COOKIE = "__Host-mr_rt";
export const INSECURE_REFRESH_COOKIE = "mr_rt";

export interface AuthDeps {
  /** Null until the runtime has a store, a token secret and a pepper. */
  service: AuthService | null;
  demo: DemoStatus;
  /** The demo account. Many people share it, so it stands for nobody and saves nothing. */
  demoUserId?: string;
  clock: Clock;
}

const loginBody = z.object({
  email: z.string().min(3).max(320),
  password: z.string().min(1).max(1_024),
});

const ERROR_TYPES: Record<AuthErrorCode, "invalid_request_error" | "authentication_error" | "permission_error" | "rate_limit_error" | "api_error"> = {
  invalid_request: "invalid_request_error",
  invalid_credentials: "authentication_error",
  token_missing: "authentication_error",
  token_invalid: "authentication_error",
  token_expired: "authentication_error",
  token_audience: "authentication_error",
  token_issuer: "authentication_error",
  token_algorithm: "authentication_error",
  token_not_yet_valid: "authentication_error",
  invalid_refresh: "authentication_error",
  refresh_expired: "authentication_error",
  refresh_reuse: "authentication_error",
  refresh_revoked: "authentication_error",
  rate_limited: "rate_limit_error",
  csrf_rejected: "permission_error",
  demo_disabled: "permission_error",
  demo_forbidden: "permission_error",
  not_configured: "api_error",
};

export function createAuthRoutes(deps: AuthDeps, site: { publicOrigin: string | null; runtime: "local" | "worker" } = { publicOrigin: null, runtime: "local" }): Hono {
  const app = new Hono();
  const secureCookie = (c: Context) => new URL(c.req.url).protocol === "https:" || onPublicHost(c, site.publicOrigin);
  // From outside, the demo account gets a member's rights, so the console shows what will work.
  const shown = <T extends { id: string; role: string }>(c: Context, user: T): T => user.id === deps.demoUserId && isRemote(c, site.runtime) ? { ...user, role: "member" } : user;

  app.post("/login", (c) =>
    failureSafe(c, async () => {
      requireTrustedOrigin(c, site.publicOrigin, { requireHeaderWithoutOrigin: false });
      const body = await readJson(c, loginBody);
      const session = await requireService(deps).login({ email: body.email, password: body.password, ip: clientIp(c) });
      writeRefreshCookie(c, session.refresh, secureCookie(c));
      return c.json(sessionBody(session.access, session.refresh, shown(c, session.user)));
    }),
  );

  app.post("/refresh", (c) =>
    failureSafe(c, async () => {
      requireTrustedOrigin(c, site.publicOrigin, { requireHeaderWithoutOrigin: true });
      const session = await requireService(deps).refresh(readRefreshCookie(c));
      writeRefreshCookie(c, session.refresh, secureCookie(c));
      return c.json(sessionBody(session.access, session.refresh, shown(c, session.user)));
    }),
  );

  app.post("/logout", (c) =>
    failureSafe(c, async () => {
      requireTrustedOrigin(c, site.publicOrigin, { requireHeaderWithoutOrigin: true });
      const revoked = deps.service ? await deps.service.logout(readRefreshCookie(c)) : 0;
      clearRefreshCookies(c);
      return c.json({ authenticated: false, authRequired: true, revoked });
    }),
  );

  app.get("/me", (c) =>
    failureSafe(c, async () => {
      const service = requireService(deps);
      const claims = await service.authenticate(bearerToken(c));
      const user = await service.profile(claims.sub);
      return c.json({ authenticated: true, user: shown(c, user), expiresAt: claims.expiresAt });
    }),
  );

  app.get("/demo-credentials", (c) => {
    if (!deps.demo.enabled) return c.json(DEMO_UNAVAILABLE, 404);
    return c.json(deps.demo);
  });

  return app;
}

async function failureSafe(c: Context, run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof AuthError)) throw error;
    if (error.retryAfterMs !== null && error.retryAfterMs > 0) {
      c.header("Retry-After", String(Math.max(1, Math.ceil(error.retryAfterMs / 1_000))));
    }
    return c.json(
      { error: { message: error.message, code: error.code, type: ERROR_TYPES[error.code] } },
      error.status as ContentfulStatusCode,
    );
  }
}

function requireService(deps: AuthDeps): AuthService {
  if (!deps.service) {
    throw new AuthError(
      "not_configured",
      "Sign-in is not configured. Set JWT_SECRET and PASSWORD_PEPPER, then create a user with `npm run auth:create-user`.",
      503,
    );
  }
  return deps.service;
}

async function readJson<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const raw = await c.req.json().catch(() => null);
  const parsed = schema.safeParse(raw ?? {});
  if (!parsed.success) throw new AuthError("invalid_request", "Enter your email and password.", 400);
  return parsed.data;
}

/** The one cookie the browser keeps. The token itself is never in the body. */
function writeRefreshCookie(c: Context, issued: IssuedRefresh, secure: boolean): void {
  setCookie(c, secure ? SECURE_REFRESH_COOKIE : INSECURE_REFRESH_COOKIE, issued.token, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    secure,
    maxAge: Math.max(60, Math.floor((issued.record.expiresAt - issued.record.createdAt) / 1_000)),
  });
}

function clearRefreshCookies(c: Context): void {
  // `__Host-` cookies only accept a deletion that keeps Secure and Path=/.
  deleteCookie(c, SECURE_REFRESH_COOKIE, { path: "/", secure: true });
  deleteCookie(c, INSECURE_REFRESH_COOKIE, { path: "/" });
}

function readRefreshCookie(c: Context): string | null {
  return getCookie(c, SECURE_REFRESH_COOKIE) ?? getCookie(c, INSECURE_REFRESH_COOKIE) ?? null;
}

function requireTrustedOrigin(c: Context, publicOrigin: string | null, options: { requireHeaderWithoutOrigin: boolean }): void {
  const origin = c.req.header("origin");
  if (origin) {
    const url = new URL(c.req.url);
    const host = c.req.header("host");
    const sameLoopbackOrigin =
      Boolean(host) && isLoopbackHost(host!) && isLoopbackHost(url.host) && origin === `${url.protocol}//${host}`;
    if (origin !== url.origin && !sameLoopbackOrigin && !(origin === publicOrigin && onPublicHost(c, publicOrigin))) {
      throw new AuthError("csrf_rejected", "Cross-origin sign-in requests are refused.", 403);
    }
    return;
  }
  if (options.requireHeaderWithoutOrigin && c.req.header("x-mr-csrf") !== "1") {
    throw new AuthError("csrf_rejected", "Send the x-mr-csrf: 1 header with cookie-based session changes.", 403);
  }
}

function bearerToken(c: Context): string | null {
  const header = c.req.header("authorization");
  return header?.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : null;
}

function clientIp(c: Context): string {
  // Cloudflare sets this one itself; a visitor can add entries to x-forwarded-for.
  const visitor = c.req.header("cf-connecting-ip");
  if (visitor) return visitor;
  const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || c.req.header("x-real-ip") || "local";
}

function sessionBody(
  access: { token: string; expiresIn: number; expiresAt: number },
  refresh: IssuedRefresh,
  user: { id: string; email: string; role: string },
) {
  return {
    authenticated: true,
    tokenType: "Bearer" as const,
    accessToken: access.token,
    expiresIn: access.expiresIn,
    expiresAt: access.expiresAt,
    refreshExpiresAt: refresh.record.expiresAt,
    user,
  };
}
