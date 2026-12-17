// @vitest-environment node
import { describe, expect, it } from "vitest";
import { fixedClock } from "../core/clock";
import { loadConfig } from "../config/config";
import { BenchEngine, type BenchExecutor } from "../bench/engine/engine";
import { MemoryBenchStore } from "../bench/core/memory";
import { MemoryAdminStore } from "../gateway/admin-store";
import { createApp, type AppDeps } from "../gateway/app";
import { hashPassword } from "./password";
import { LoginRateLimiter } from "./rate-limit";
import type { AuthDeps } from "./routes";
import { AuthService } from "./service";
import { MemoryAuthStore } from "./store";
import { signAccessToken, type TokenConfig } from "./tokens";

const versions = { catalogVersion: "cat-1", gatewayVersion: "0.1.0", policyVersion: null };
const executor: BenchExecutor = {
  execute: async () => ({
    output: "42",
    finishReason: "stop",
    servedModel: "a/b",
    endpointId: "p1/a/b",
    providerServed: "p1",
    ttfbMs: 1,
    totalMs: 2,
    tokensIn: 1,
    tokensOut: 1,
    costPico: 1,
  }),
};

const SECRET = "s".repeat(48);
const PEPPER = "test-pepper-value";
const ITERATIONS = 210_000;
const PASSWORD = "correct horse battery staple";
const JSON_HEADERS = { "Content-Type": "application/json" };
const CSRF = { "x-mr-csrf": "1" };

interface SessionBody {
  accessToken: string;
  expiresIn: number;
  expiresAt: number;
  user: { id: string; email: string; role: string };
}

async function harness(
  options: { limiter?: LoginRateLimiter; adminToken?: string; withoutService?: boolean; demo?: boolean } = {},
) {
  const clock = fixedClock(1_700_000_000_000);
  const config = loadConfig({
    env: {
      ...(options.adminToken ? { ADMIN_TOKEN: options.adminToken } : {}),
      JWT_SECRET: SECRET,
      PASSWORD_PEPPER: PEPPER,
      PASSWORD_ITERATIONS: String(ITERATIONS),
    },
  });

  const store = new MemoryAuthStore();
  const passwordHash = await hashPassword(PASSWORD, PEPPER, { iterations: ITERATIONS });
  const account = await store.upsertUser({ email: "admin@example.com", passwordHash, role: "admin", now: clock.now() });

  const tokens: TokenConfig = {
    secret: SECRET,
    issuer: config.auth.jwtIssuer,
    audience: config.auth.jwtAudience,
    kid: config.auth.jwtKid,
    nowSeconds: () => Math.floor(clock.now() / 1_000),
  };
  const service = options.withoutService
    ? null
    : new AuthService({
        store,
        tokens,
        pepper: PEPPER,
        iterations: ITERATIONS,
        now: () => clock.now(),
        ...(options.limiter ? { limiter: options.limiter } : {}),
      });

  const admin = new MemoryAdminStore(clock);
  const bench = new MemoryBenchStore();
  const engine = new BenchEngine({ store: bench, clock, executor, versions, stepItems: 20, delay: async () => {} });
  const auth: AuthDeps = {
    service,
    demo: options.demo
      ? { enabled: true, credentials: { email: "demo@example.com", password: "demo-pass" }, warning: "Demo mode is on." }
      : { enabled: false, reason: "off" },
    clock,
  };

  const deps: AppDeps = {
    config,
    admin,
    bench,
    engine,
    clock,
    versions,
    catalog: { version: "cat-1", size: 0, updatedAt: 0, loaded: true },
    auth,
  };
  return { app: createApp(deps), store, tokens, account, clock };
}

function signIn(app: Awaited<ReturnType<typeof harness>>["app"], password = PASSWORD) {
  return app.request("/admin/api/auth/login", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({ email: "admin@example.com", password }),
  });
}

describe("auth routes", () => {
  it("signs in, issues a bearer token, and guards the admin API", async () => {
    const { app } = await harness();
    const login = await signIn(app);
    expect(login.status).toBe(200);

    const body = (await login.json()) as SessionBody;
    expect(body.accessToken.split(".")).toHaveLength(3);
    expect(body.expiresIn).toBe(900);
    expect(body.user).toMatchObject({ email: "admin@example.com", role: "admin" });

    const cookie = login.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("mr_rt=");
    expect(cookie).toContain("HttpOnly");
    expect(JSON.stringify(body)).not.toContain("mr_rt");

    expect((await app.request("/admin/api/settings")).status).toBe(401);
    expect((await app.request("/admin/api/settings", { headers: { Authorization: `Bearer ${body.accessToken}` } })).status).toBe(200);

    const me = await app.request("/admin/api/auth/me", { headers: { Authorization: `Bearer ${body.accessToken}` } });
    expect(await me.json()).toMatchObject({ authenticated: true, user: { email: "admin@example.com" } });

    const session = await app.request("/admin/api/session", { headers: { Authorization: `Bearer ${body.accessToken}` } });
    expect(await session.json()).toEqual({ authenticated: true, authRequired: true });
  });

  it("rejects a wrong password without revealing whether the account exists", async () => {
    const { app } = await harness();
    const wrong = await signIn(app, "not the password");
    expect(wrong.status).toBe(401);
    expect(JSON.stringify(await wrong.json())).toContain("do not match");

    const unknown = await app.request("/admin/api/auth/login", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: "nobody@example.com", password: PASSWORD }),
    });
    expect(unknown.status).toBe(401);
    expect(JSON.stringify(await unknown.json())).toContain("do not match");
  });

  it("rate limits an account before hashing and sends Retry-After", async () => {
    const { app, clock } = await harness({
      limiter: new LoginRateLimiter(
        { account: { limit: 2, windowMs: 60_000 }, ip: { limit: 1_000, windowMs: 60_000 } },
        () => clock.now(),
      ),
    });
    expect((await signIn(app, "wrong")).status).toBe(401);
    expect((await signIn(app, "wrong")).status).toBe(401);
    const blocked = await signIn(app, "wrong");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBe("60");
    expect(JSON.stringify(await blocked.json())).toContain("rate_limited");
  });

  it("rotates the refresh token and revokes the family on reuse", async () => {
    const { app } = await harness();
    const firstCookie = (await signIn(app)).headers.get("set-cookie") ?? "";
    expect(firstCookie).not.toBe("");

    const refreshed = await app.request("/admin/api/auth/refresh", { method: "POST", headers: { cookie: firstCookie, ...CSRF } });
    expect(refreshed.status).toBe(200);
    const secondCookie = refreshed.headers.get("set-cookie") ?? "";
    expect(secondCookie).not.toBe(firstCookie);

    const reuse = await app.request("/admin/api/auth/refresh", { method: "POST", headers: { cookie: firstCookie, ...CSRF } });
    expect(reuse.status).toBe(401);
    expect(JSON.stringify(await reuse.json())).toContain("refresh_reuse");

    // The reused token revoked the whole family, so the newest one is dead too.
    const afterReuse = await app.request("/admin/api/auth/refresh", { method: "POST", headers: { cookie: secondCookie, ...CSRF } });
    expect(afterReuse.status).toBe(401);
  });

  it("logs out by revoking the family and clearing both cookie names", async () => {
    const { app } = await harness();
    const cookie = (await signIn(app)).headers.get("set-cookie") ?? "";
    const logout = await app.request("/admin/api/auth/logout", { method: "POST", headers: { cookie, ...CSRF } });
    expect(logout.status).toBe(200);
    const cleared = logout.headers.get("set-cookie") ?? "";
    expect(cleared).toContain("mr_rt=;");
    expect(cleared).toContain("__Host-mr_rt=;");

    const after = await app.request("/admin/api/auth/refresh", { method: "POST", headers: { cookie, ...CSRF } });
    expect(after.status).toBe(401);
  });

  it("refuses cross-origin sign-in and cookie writes without the CSRF header", async () => {
    const { app } = await harness();
    const cross = await app.request("/admin/api/auth/login", {
      method: "POST",
      headers: { ...JSON_HEADERS, origin: "https://evil.example" },
      body: JSON.stringify({ email: "admin@example.com", password: PASSWORD }),
    });
    expect(cross.status).toBe(403);
    expect(JSON.stringify(await cross.json())).toContain("csrf_rejected");

    const cookie = (await signIn(app)).headers.get("set-cookie") ?? "";
    const noHeader = await app.request("/admin/api/auth/refresh", { method: "POST", headers: { cookie } });
    expect(noHeader.status).toBe(403);
  });

  it("uses a __Host- cookie on HTTPS and mr_rt on plain HTTP", async () => {
    const { app } = await harness();
    const secure = await app.request("https://console.example/admin/api/auth/login", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ email: "admin@example.com", password: PASSWORD }),
    });
    expect(secure.status).toBe(200);
    const setCookie = secure.headers.get("set-cookie") ?? "";
    expect(setCookie.startsWith("__Host-mr_rt=")).toBe(true);
    expect(setCookie).toContain("Secure");
  });

  it("returns demo credentials only when demo mode is on", async () => {
    const off = await harness();
    expect((await off.app.request("/admin/api/auth/demo-credentials")).status).toBe(404);

    const on = await harness({ demo: true });
    const response = await on.app.request("/admin/api/auth/demo-credentials");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ enabled: true, credentials: { email: "demo@example.com" } });
  });

  it("reports sign-in as not configured instead of leaking a 500", async () => {
    const { app } = await harness({ withoutService: true });
    const response = await signIn(app);
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).toContain("not_configured");
  });

  it("keeps ADMIN_TOKEN as a fallback and rejects a foreign JWT", async () => {
    const { app, tokens } = await harness({ adminToken: "admin-token-123" });
    const foreign = await signAccessToken({ ...tokens, secret: "x".repeat(48) }, { sub: "intruder", role: "admin" });
    expect((await app.request("/admin/api/settings", { headers: { Authorization: `Bearer ${foreign.token}` } })).status).toBe(401);
    expect((await app.request("/admin/api/settings", { headers: { Authorization: "Bearer admin-token-123" } })).status).toBe(200);
  });

  it("requires the CSRF header for cookie-authenticated admin writes", async () => {
    const { app } = await harness({ adminToken: "admin-token-123" });
    const headers = { ...JSON_HEADERS, cookie: "mr_admin=admin-token-123" };
    expect((await app.request("/admin/api/settings", { method: "PUT", headers, body: "{}" })).status).toBe(403);
    expect(
      (await app.request("/admin/api/settings", { method: "PUT", headers: { ...headers, ...CSRF }, body: "{}" })).status,
    ).toBe(200);
  });
});
