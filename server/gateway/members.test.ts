// @vitest-environment node
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { hashPassword } from "../auth/password";
import type { AuthDeps } from "../auth/routes";
import { AuthService } from "../auth/service";
import { MemoryAuthStore } from "../auth/store";
import { signAccessToken, type Role, type TokenConfig } from "../auth/tokens";
import { BenchEngine } from "../bench/engine/engine";
import { MemoryBenchStore } from "../bench/core/memory";
import { loadCatalogIndex } from "../catalog/load";
import { defaultPolicy } from "../router/policy";
import { loadConfig } from "../config/config";
import { fixedClock } from "../core/clock";
import { openSqliteGuideStore } from "../guide/local/sqlite";
import { baselineRewrite } from "../router/prompt-optimize";
import type { GuideTaskInput } from "../../src/lib/api/schemas";
import { MemoryAdminStore } from "./admin-store";
import { createApp } from "./app";

const PUBLIC = "https://guide.example.test";
const SECRET_TEXT = "PLATYPUS-4711 needs a new roof";
const catalog = loadCatalogIndex(readFileSync("catalog/snapshot.json", "utf8"));
const versions = { catalogVersion: "c", gatewayVersion: "g", policyVersion: null };
const task: GuideTaskInput = {
  draft: SECRET_TEXT, question: "Which roof?", asked: "answered", answer: "The red one", suggested: `Better: ${SECRET_TEXT}`, editor: "m", final: null,
  work: "chat", access: ["claude"], picks: [{ kind: "best", id: "a/b", name: "B", chance: 0.5, costUsd: 0.01 }],
};

async function harness(path = ":memory:") {
  const clock = fixedClock(1_700_000_000_000);
  const env = { JWT_SECRET: "s".repeat(48), PASSWORD_PEPPER: "pepper", PASSWORD_ITERATIONS: "210000", PUBLIC_ORIGIN: PUBLIC, ADMIN_TOKEN: "admin-token-123" };
  const config = loadConfig({ env });
  const users = new MemoryAuthStore();
  const tokens: TokenConfig = { secret: env.JWT_SECRET, issuer: config.auth.jwtIssuer, audience: config.auth.jwtAudience, kid: config.auth.jwtKid, nowSeconds: () => clock.now() / 1_000 };
  const service = new AuthService({ store: users, tokens, pepper: "pepper", iterations: 210_000, now: () => clock.now() });
  const bench = new MemoryBenchStore();
  const engine = new BenchEngine({ store: bench, clock, executor: { execute: async () => { throw new Error("no model calls"); } }, versions, stepItems: 1, delay: async () => {} });
  const guide = openSqliteGuideStore(path);
  await guide.migrate();
  const auth: AuthDeps = { service, demo: { enabled: false, reason: "off" }, clock };
  const app = createApp({
    config, clock, versions, bench, engine, admin: new MemoryAdminStore(clock), guide: { store: guide },
    catalog: { version: "c", size: 0, updatedAt: 0, loaded: true }, auth,
    routing: { catalog, policy: defaultPolicy(), configuredProviders: new Set() },
    fetchImpl: async () => { throw new Error("no network"); },
    optimizePrompt: async (input) => baselineRewrite(input),
  });
  async function account(name: string, role: Role, passwordHash = "unused") {
    const { user } = await users.upsertUser({ email: `${name}@example.test`, passwordHash, role, now: clock.now() });
    const { token } = await signAccessToken(tokens, { sub: user.id, role });
    const call = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => app.request(url, {
      method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { user, call };
  }
  return { app, account, users, guide, clock, auth };
}

const OPEN_TO_MEMBERS = [
  "GET /admin/api/status", "POST /admin/api/routing/recommend", "POST /admin/api/routing/optimize", "GET /admin/api/guide/me", "PUT /admin/api/guide/consent",
  "GET /admin/api/guide/tasks", "DELETE /admin/api/guide/tasks", "PUT /admin/api/guide/tasks/:id", "PUT /admin/api/guide/tasks/:id/outcome",
];
const NEEDS_NO_ACCOUNT = /^\/admin\/api\/(?:session|login|logout|auth\/.*)$/;

describe("what a member can reach", () => {
  it("refuses every admin route except the short list, for members and for the demo account from outside", async () => {
    const { app, account, auth } = await harness();
    const member = await account("friend", "member");
    const owner = await account("owner", "admin");
    const demo = await account("demo", "admin");
    auth.demoUserId = demo.user.id;
    const outside = { host: "guide.example.test", "cf-connecting-ip": "203.0.113.9" };
    const routes = [...new Set(app.routes.filter(({ method, path }) => method !== "ALL" && path.startsWith("/admin/") && !NEEDS_NO_ACCOUNT.test(path)).map(({ method, path }) => `${method} ${path}`))];
    expect(routes.length).toBeGreaterThan(50);
    expect(routes).toEqual(expect.arrayContaining(OPEN_TO_MEMBERS));
    for (const route of routes) {
      const [method, path] = route.split(" ") as [string, string];
      const url = path.replace(/:\w+(?:\{[^}]*\})?/g, "x");
      const body = method === "GET" ? undefined : {};
      const asMember = (await member.call(method, url, body)).status;
      const demoOutside = (await demo.call(method, url, body, outside)).status;
      const nobody = (await app.request(url, { method })).status;
      expect(nobody, route).toBe(401);
      if (OPEN_TO_MEMBERS.includes(route)) continue;
      expect(asMember, `member: ${route}`).toBe(403);
      expect(demoOutside, `demo account from outside: ${route}`).toBe(403);
    }
    // The owner keeps every page, here and from outside; the demo account keeps them here.
    for (const [who, headers] of [[owner, {}], [owner, outside], [demo, {}]] as const) expect((await who.call("GET", "/admin/api/settings", undefined, headers)).status).toBe(200);
  });

  it("does not let odd spellings of a path through", async () => {
    const { account } = await harness();
    const member = await account("friend", "member");
    for (const path of ["/admin/api/guide/../settings", "/admin/api/auth/%2e%2e/settings", "/admin/api/%73ettings", "/admin/api/settings/", "/admin/api//settings", "/admin/api/status/../keys", "/admin/api/guide/me%2f..%2f..%2fkeys"]) {
      expect([403, 404], path).toContain((await member.call("GET", path)).status);
    }
  });

  it("does not let a member, or the demo account from outside, call models", async () => {
    const { account, auth } = await harness();
    const chat = { model: "router/free", messages: [{ role: "user", content: "hi" }] };
    const outside = { host: "guide.example.test" };
    const member = await account("friend", "member");
    const owner = await account("owner", "admin");
    const demo = await account("demo", "admin");
    auth.demoUserId = demo.user.id;
    expect((await member.call("POST", "/api/v1/chat/completions", chat)).status).toBe(403);
    expect((await member.call("GET", "/api/v1/generation?id=x")).status).toBe(403);
    expect((await demo.call("POST", "/api/v1/chat/completions", chat, outside)).status).toBe(403);
    // Allowed: it gets as far as looking for a model, and this test has none connected.
    for (const who of [owner, demo]) expect((await who.call("GET", "/api/v1/generation?id=x")).status).toBe(404);
    expect((await owner.call("GET", "/api/v1/generation?id=x", undefined, outside)).status).toBe(404);
  });

  it("locks a removed friend out at once and limits how fast a member may ask", async () => {
    const { account, users } = await harness();
    const member = await account("friend", "member");
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) statuses.push((await member.call("POST", "/admin/api/routing/optimize", {})).status);
    expect(statuses.slice(0, 30)).not.toContain(429);
    expect(statuses[30]).toBe(429);
    expect((await member.call("GET", "/admin/api/status")).status).toBe(200);
    await users.disableUser(member.user.id, 1);
    expect((await member.call("GET", "/admin/api/status")).status).toBe(401);
  });
});

describe("signing in through the public address", () => {
  it("accepts only the configured address, sets a secure cookie, and shows the demo account as a member", async () => {
    const { app, account, auth } = await harness();
    const { user } = await account("owner", "admin", await hashPassword("a long password", "pepper", { iterations: 210_000 }));
    const login = (origin: string, host: string) => app.request("http://localhost:3000/admin/api/auth/login", {
      method: "POST", headers: { origin, host, "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" },
      body: JSON.stringify({ email: "owner@example.test", password: "a long password" }),
    });
    expect((await login("https://evil.test", "guide.example.test")).status).toBe(403);
    expect((await login(PUBLIC, "other.example.test")).status).toBe(403);
    const response = await login(PUBLIC, "guide.example.test");
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toMatch(/^__Host-mr_rt=.*Secure/);
    const role = async (from: Response) => (await from.json() as { user: { role: string } }).user.role;
    expect(await role(response)).toBe("admin");
    auth.demoUserId = user.id;
    expect(await role(await login(PUBLIC, "guide.example.test"))).toBe("member");
  });

  it("refuses a public address that is not https", () => {
    expect(() => loadConfig({ env: { PUBLIC_ORIGIN: "http://guide.example.test" } })).toThrow(/https/);
    expect(() => loadConfig({ env: { PUBLIC_ORIGIN: `${PUBLIC}/dashboard` } })).toThrow(/https/);
  });
});

describe("saved tasks", () => {
  it("writes nothing for someone who has not agreed, said no, or changed their mind", async () => {
    const directory = mkdtempSync(join(tmpdir(), "guide-"));
    const { account } = await harness(join(directory, "guide.db"));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { call } = await account("friend", "member");
    const files = () => readdirSync(directory).map((name) => readFileSync(join(directory, name)).toString("latin1")).join();

    expect(await (await call("GET", "/admin/api/guide/me")).json()).toEqual({ canSave: true, consent: null, saved: 0 });
    expect((await call("POST", "/admin/api/routing/optimize", { prompt: SECRET_TEXT })).status).toBe(200);
    expect((await call("PUT", "/admin/api/guide/tasks/t1", task)).status).toBe(403);
    await call("PUT", "/admin/api/guide/consent", { agreed: false });
    expect((await call("PUT", "/admin/api/guide/tasks/t1", task)).status).toBe(403);
    expect(files()).not.toContain("PLATYPUS");

    await call("PUT", "/admin/api/guide/consent", { agreed: true });
    expect((await call("PUT", "/admin/api/guide/tasks/t1", task)).status).toBe(200);
    expect((await call("PUT", "/admin/api/guide/tasks/t1/outcome", { outcome: "yes", used: "a/b" })).status).toBe(200);
    expect(await (await call("GET", "/admin/api/guide/tasks")).json()).toMatchObject({ tasks: [{ id: "t1", ...task, outcome: "yes", used: "a/b" }] });
    expect(files()).toContain("PLATYPUS");

    await call("PUT", "/admin/api/guide/consent", { agreed: false });
    expect((await call("PUT", "/admin/api/guide/tasks/t1", { ...task, draft: "changed" })).status).toBe(403);
    expect((await call("PUT", "/admin/api/guide/tasks/t1/outcome", { outcome: "no", used: null })).status).toBe(404);
    expect(await (await call("DELETE", "/admin/api/guide/tasks")).json()).toEqual({ ok: true, deleted: 1 });
    expect(files()).not.toContain("PLATYPUS");
    expect(JSON.stringify([...log.mock.calls, ...error.mock.calls])).not.toContain("PLATYPUS");
    log.mockRestore();
    error.mockRestore();
  });

  it("keeps people apart, even when two tasks have the same id", async () => {
    const { account } = await harness();
    const [a, b] = [await account("a", "member"), await account("b", "admin")];
    for (const { call } of [a, b]) await call("PUT", "/admin/api/guide/consent", { agreed: true });
    await a.call("PUT", "/admin/api/guide/tasks/t1", task);
    expect(await (await b.call("GET", "/admin/api/guide/tasks")).json()).toEqual({ tasks: [] });
    expect((await b.call("PUT", "/admin/api/guide/tasks/t1/outcome", { outcome: "no", used: null })).status).toBe(404);
    await b.call("PUT", "/admin/api/guide/tasks/t1", { ...task, draft: "mine" });
    await b.call("DELETE", "/admin/api/guide/tasks");
    expect(await (await a.call("GET", "/admin/api/guide/tasks")).json()).toMatchObject({ tasks: [{ draft: SECRET_TEXT }] });
  });

  it("saves nothing for the demo account, which many people share", async () => {
    const { account, auth } = await harness();
    const demo = await account("demo", "admin");
    auth.demoUserId = demo.user.id;
    expect(await (await demo.call("GET", "/admin/api/guide/me")).json()).toEqual({ canSave: false, consent: null, saved: 0 });
    expect((await demo.call("PUT", "/admin/api/guide/consent", { agreed: true })).status).toBe(403);
    expect((await demo.call("PUT", "/admin/api/guide/tasks/t1", task)).status).toBe(403);
    const ask = (ip: string) => demo.call("POST", "/admin/api/routing/optimize", {}, { "cf-connecting-ip": ip });
    for (let i = 0; i < 30; i++) await ask("203.0.113.1");
    expect([(await ask("203.0.113.1")).status, (await ask("203.0.113.2")).status]).toEqual([429, 400]);
  });

  it("saves nothing without a person: the shared token belongs to nobody", async () => {
    const { app } = await harness();
    const headers = { authorization: "Bearer admin-token-123", "content-type": "application/json" };
    expect(await (await app.request("/admin/api/guide/me", { headers })).json()).toEqual({ canSave: false, consent: null, saved: 0 });
    expect((await app.request("/admin/api/guide/consent", { method: "PUT", headers, body: JSON.stringify({ agreed: true }) })).status).toBe(403);
  });
});
