import { bodyLimit } from "hono/body-limit";
import { assertMemberRoute, isLoopbackHost, isRemote, onPublicHost, type Caller } from "./caller";
import { createGuideApi } from "./guide-api";
import type { GuideStore } from "../guide/store";
import { TokenBucketRateLimiter } from "./limits";
import { Hono, type Context } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { GatewayError, errorResponseBody } from "../core/errors";
import type { Clock } from "../core/clock";
import type { Config } from "../config/config";
import type { BenchStore } from "../bench/core/storage";
import type { BenchEngine, EngineVersions } from "../bench/engine/engine";
import type { PriceLookup, TokenPricing } from "../core/money";
import { ACCESS_KEY_PREFIX, sha256Hex, type AdminStore } from "./admin-store";
import { createAuthRoutes, type AuthDeps } from "../auth/routes";
import { AuthError } from "../auth/tokens";
import { createBenchApi, type BenchApiDeps } from "./bench-api";
import { createClaimsApi } from "./claims-api";
import { createCatalogApi, type RoutingDeps } from "./catalog-api";
import { createWatchApi } from "./watch-api";
import type { CatalogWatch } from "../catalog/watch/watcher";
import { createChatApi } from "./chat";
import { createLabelsApi } from "./labels-api";
import { createWinnerRulesApi } from "./winner-rules-api";
import { createSimulateApi } from "./simulate-api";
import { createDriftApi } from "./drift-api";
import type { DriftRunner } from "../bench/drift-runner";
import { addProviderKeyRoute, type ProviderKeyStore } from "./provider-keys";
import { probeProvider } from "./provider-probe";
import { createPromptTestApi, type PromptTestApiDeps } from "./prompt-test-api";
import type { BenchExecutor } from "../bench/engine/engine";
import { defaultPolicy } from "../router/policy";
import type { PromptEditorCatalog, PromptOptimizer, PromptRepairer } from "../router/prompt-optimize";
import { createPromptOptimizationApi } from "./prompt-optimization-api";
import { keyPrivacySchema, policySchema, settingsSchema, smartRoutingSchema, type AccessKey, type GatewayStatus, type RequestLog } from "../../src/lib/api/schemas";

export interface CatalogStatus {
  version: string;
  size: number;
  updatedAt: number;
  loaded: boolean;
}

export interface AppDeps {
  config: Config;
  /** The daily check for new models, once it has started. */
  watch?: { current: CatalogWatch | null };
  admin: AdminStore;
  bench: BenchStore;
  engine: BenchEngine;
  clock: Clock;
  versions: EngineVersions;
  catalog: CatalogStatus;
  /** Catalog-backed routing. Omit before the snapshot is loaded. */
  routing?: RoutingDeps;
  optimizePrompt?: PromptOptimizer;
  /** Fixes a prompt from its failed answers; the local Ollama editor on Node. */
  repairPrompt?: PromptRepairer;
  /** Local editor models, and the larger local test limits; absent on the Worker. */
  promptEditors?: PromptEditorCatalog;
  promptTestLimits?: PromptTestApiDeps["limits"];
  /** Runs prompt-variant tests on one pinned model. The runtime passes its bench executor. */
  promptTestExecutor?: BenchExecutor;
  baseUrl?: string;
  pricing?: PriceLookup;
  /** Scheduled drift re-runs; the local gateway only (decision 0035). */
  driftRunner?: DriftRunner;
  fetchImpl?: BenchApiDeps["fetchImpl"];
  /** Provider credentials by provider id; local providers return null. */
  providerKeyFor?: (providerId: string) => string | null;
  /** Where the console saves provider keys; absent on the Worker. */
  providerKeys?: ProviderKeyStore;
  hfToken?: string | null;
  /** Compute a finished run's summary inside `/step`. Local fallback only. */
  inlineFinalize?: boolean;
  /** Queue dispatch, when the runtime has a Queues producer binding. */
  dispatch?: BenchApiDeps["dispatch"];
  /**
   * JWT sign-in. The object is shared with the runtime, which assigns `service`
   * once storage and secrets are ready; requests wait on the runtime's `ready`
   * promise before the app sees them.
   */
  auth?: AuthDeps;
  /** Tasks that people agreed to save. The runtime fills in `store` once the file is open; null saves nothing. */
  guide?: { store: GuideStore | null };
}

const PUBLIC_ADMIN_PATHS = new Set([
  "/admin/api/session",
  "/admin/api/login",
  "/admin/api/logout",
]);

/** Previews a member may ask for in a minute. Each may keep the local model busy for some seconds. */
const MEMBER_PREVIEWS_PER_MINUTE = 30;

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  const memberLimit = new TokenBucketRateLimiter(MEMBER_PREVIEWS_PER_MINUTE, () => deps.clock.now());
  const memberBody = bodyLimit({
    maxSize: 128 * 1024,
    onError: () => { throw GatewayError.payloadTooLarge("This request is too large."); },
  });

  app.get("/health", (c) => c.json({ ok: true, at: deps.clock.now() }));

  app.get("/ready", async (c) => {
    const checks = { storage: "ok" as "ok" | "down", catalog: deps.catalog.loaded ? ("ok" as const) : ("missing" as const) };
    try {
      await deps.admin.getSettings();
    } catch {
      checks.storage = "down";
    }
    const ready = checks.storage === "ok" && checks.catalog === "ok";
    return c.json({ ready, checks }, ready ? 200 : 503);
  });

  /**
   * OpenRouter generation lookup, served from the local request log. The id is
   * the `X-Generation-Id` returned by the chat route.
   */
  app.get("/api/v1/generation", async (c) => {
    await authorizeApiCall(deps, c);
    const id = c.req.query("id")?.trim();
    if (!id) throw GatewayError.badRequest("An id query parameter is required.", "id");
    const request = await deps.admin.getRequest(id);
    if (!request) throw GatewayError.notFound(`Generation ${id} not found.`);
    return c.json({ data: toOpenRouterGeneration(request) });
  });

  app.get("/admin/api/session", async (c) => c.json(await sessionFor(deps, c)));

  app.post("/admin/api/login", async (c) => {
    const body = await readBody(c, z.object({ token: z.string().min(1) }));
    if (!deps.config.auth.adminToken) {
      return c.json({ authenticated: true, authRequired: false });
    }
    if (body.token !== deps.config.auth.adminToken) throw GatewayError.unauthorized("That admin token is not valid.");
    setCookie(c, "mr_admin", body.token, {
      httpOnly: true,
      sameSite: "Lax",
      path: "/",
      secure: true,
      maxAge: 60 * 60 * 12,
    });
    return c.json({ authenticated: true, authRequired: true });
  });

  app.post("/admin/api/logout", (c) => {
    deleteCookie(c, "mr_admin", { path: "/" });
    return c.json({ authenticated: false, authRequired: Boolean(deps.config.auth.adminToken) });
  });

  // Mounted before the guard on purpose: every auth route authenticates
  // itself and must stay reachable without an access token.
  app.route(
    "/admin/api/auth",
    createAuthRoutes(deps.auth ?? { service: null, demo: { enabled: false, reason: "off" }, clock: deps.clock }, { publicOrigin: deps.config.auth.publicOrigin, runtime: deps.config.runtime }),
  );

  app.use("/admin/api/*", async (c, next) => {
    const path = new URL(c.req.url).pathname;
    if (PUBLIC_ADMIN_PATHS.has(path) || path.startsWith("/admin/api/auth/")) return next();
    const caller = await requireAdmin(deps, c);
    c.set("caller", caller);
    if (caller.role === "admin") return next();
    assertMemberRoute(c);
    if (c.req.method === "POST") {
      const decision = await memberLimit.consume(caller.id ?? c.req.header("cf-connecting-ip") ?? "shared");
      if (!decision.allowed) throw GatewayError.tooManyRequests("That was a lot of requests. Wait a minute and try again.", decision.retryAfterMs);
    }
    return memberBody(c, next);
  });

  app.get("/admin/api/status", (c) => {
    const status: GatewayStatus = {
      runtime: deps.config.runtime,
      version: deps.versions.gatewayVersion,
      catalogVersion: deps.catalog.version,
      catalogUpdatedAt: deps.catalog.updatedAt,
      catalogSize: deps.catalog.size,
      health: deps.catalog.loaded ? "running" : "setup_needed",
      authRequired: Boolean(deps.auth?.service || deps.config.auth.adminToken) || deps.config.runtime === "worker",
      adminTokenConfigured: Boolean(deps.config.auth.adminToken),
      baseUrl: deps.baseUrl ?? "",
    };
    return c.json(status);
  });

  app.get("/admin/api/settings", async (c) => c.json(await deps.admin.getSettings()));

  app.put("/admin/api/settings", async (c) => {
    const patch = await readBody(c, settingsSchema.partial());
    const saved = await deps.admin.saveSettings(patch);
    return c.json(saved);
  });

  app.get("/admin/api/keys", async (c) => c.json(await deps.admin.listKeys()));

  app.post("/admin/api/keys", async (c) => {
    const body = await readBody(
      c,
      z.object({
        name: z.string().min(1).max(80),
        note: z.string().max(500).optional(),
        rateLimitPerMin: z.number().int().min(1).max(100_000).nullable().optional(),
        monthlyCapUsd: z.number().positive().nullable().optional(),
        privacy: keyPrivacySchema.optional(),
        defaultRoute: z.string().min(1).max(120).nullable().optional(),
      }),
    );
    // The secret is returned in this response and never stored or logged.
    return c.json(
      await deps.admin.createKey({
        name: body.name,
        ...(body.note ? { note: body.note } : {}),
        rateLimitPerMin: body.rateLimitPerMin ?? null,
        monthlyCapUsd: body.monthlyCapUsd ?? null,
        privacy: body.privacy ?? "any",
        defaultRoute: body.defaultRoute ?? null,
      }),
      201,
    );
  });

  app.delete("/admin/api/keys/:id", async (c) => {
    const revoked = await deps.admin.revokeKey(c.req.param("id"));
    if (!revoked) throw GatewayError.notFound("Access key not found.");
    return c.json({ ok: true });
  });

  app.get("/admin/api/routing/policy", async (c) => c.json(await deps.admin.getPolicy()));

  app.put("/admin/api/routing/policy", async (c) => {
    const policy = await readBody(c, policySchema);
    if (policy.advancedYaml) {
      try {
        parseYaml(policy.advancedYaml);
      } catch {
        throw GatewayError.badRequest("The advanced YAML is not valid YAML.", "advancedYaml");
      }
    }
    const saved = await deps.admin.savePolicy({ ...policy, updatedAt: deps.clock.now() });
    return c.json(saved);
  });

  app.get("/admin/api/routing/versions", async (c) => c.json(await deps.admin.listPolicyVersions()));

  app.post("/admin/api/routing/restore", async (c) => {
    const body = await readBody(c, z.object({ id: z.string().min(1) }));
    return c.json(await deps.admin.restorePolicy(body.id));
  });


  app.get("/admin/api/stats", async (c) => {
    const range = c.req.query("range");
    const safeRange = range === "1h" || range === "7d" ? range : "24h";
    return c.json(await deps.admin.stats(safeRange, deps.clock.now()));
  });

  app.get("/admin/api/requests", async (c) => {
    const status = c.req.query("status");
    return c.json(
      await deps.admin.listRequests({
        cursor: c.req.query("cursor") || null,
        limit: Math.min(200, Math.max(1, Number(c.req.query("limit") ?? 50))),
        ...(status === "ok" || status === "error" ? { status } : {}),
      }),
    );
  });

  app.get("/admin/api/requests/:id", async (c) => {
    const request = await deps.admin.getRequest(c.req.param("id"));
    if (!request) throw GatewayError.notFound("Request not found.");
    return c.json(request);
  });

  app.delete("/admin/api/requests", async (c) => {
    const deleted = await deps.admin.clearRequests();
    return c.json({ ok: true, deleted });
  });

  app.get("/admin/api/providers/local-detect", (c) => c.json([]));

  const routing = deps.routing ?? { catalog: null, policy: defaultPolicy(), configuredProviders: new Set() };

  app.post("/admin/api/providers/:id/test", async (c) => {
    if (!routing.catalog) throw new GatewayError("not_configured", "The routing catalog is not loaded.", 503);
    const provider = routing.catalog.getProvider(c.req.param("id"));
    if (!provider) throw GatewayError.notFound("Provider not found.");
    const { ok, latencyMs, message } = await probeProvider({
      provider, apiKey: deps.providerKeyFor?.(provider.id) ?? null, clock: deps.clock,
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    });
    return c.json({ ok, latencyMs, message });
  });
  addProviderKeyRoute(app, {
    routing, clock: deps.clock,
    ...(deps.providerKeys ? { store: deps.providerKeys } : {}),
    ...(deps.providerKeyFor ? { keyFor: deps.providerKeyFor } : {}),
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  });

  const catalogApi = createCatalogApi({ routing, clock: deps.clock, requestLog: deps.bench });
  app.route("/", catalogApi);
  app.route("/", createPromptOptimizationApi({
    optimize: deps.optimizePrompt,
    recommend: async (input) => {
      if (!routing.catalog) throw new GatewayError("not_configured", "The routing catalog is not loaded.", 503);
      // Call the same recommendation action in-process for both drafts.
      const response = await catalogApi.request("/admin/api/routing/recommend", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
      });
      return smartRoutingSchema.parse(await response.json());
    },
  }));

  app.route("/", createPromptTestApi({
    routing,
    ...(deps.optimizePrompt ? { optimize: deps.optimizePrompt } : {}),
    ...(deps.repairPrompt ? { repair: deps.repairPrompt } : {}),
    ...(deps.promptEditors ? { editors: deps.promptEditors } : {}),
    ...(deps.promptTestLimits ? { limits: deps.promptTestLimits } : {}),
    history: deps.bench,
    now: () => deps.clock.now(),
    ...(deps.promptTestExecutor ? { executor: deps.promptTestExecutor } : {}),
  }));

  app.route("/", createWinnerRulesApi({ store: deps.bench, routing, clock: deps.clock }));
  app.route("/", createSimulateApi({ routing, requestLog: deps.bench, clock: deps.clock }));
  app.route("/", createDriftApi({
    store: deps.bench,
    clock: deps.clock,
    probes: deps.config.probes,
    ...(deps.driftRunner ? { runner: deps.driftRunner } : {}),
    ...(deps.pricing ? { pricing: deps.pricing } : {}),
  }));

  app.route("/", createWatchApi({ watch: deps.watch ?? { current: null }, catalog: deps.catalog }));
  app.route("/", createGuideApi({ guide: deps.guide ?? { store: null }, clock: deps.clock }));
  app.route("/", createLabelsApi({
    store: deps.bench,
    clock: deps.clock,
    routing,
    logPrompts: deps.config.logging.prompts,
  }));

  app.route(
    "/",
    createChatApi({
      routing,
      clock: deps.clock,
      admin: deps.admin,
      keyFor: deps.providerKeyFor ?? (() => null),
      logPrompts: deps.config.logging.prompts,
      authorize: (c) => authorizeApiCall(deps, c),
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    }),
  );

  app.route(
    "/admin/api/bench",
    createBenchApi({
      store: deps.bench,
      engine: deps.engine,
      clock: deps.clock,
      ...(deps.hfToken !== undefined ? { hfToken: deps.hfToken } : {}),
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      ...(deps.pricing ? { pricing: deps.pricing } : {}),
      get catalog() { return routing.catalog ?? undefined; },
      ...(routing.configuredProviders ? { configuredProviders: routing.configuredProviders } : {}),
      ...(deps.inlineFinalize !== undefined ? { inlineFinalize: deps.inlineFinalize } : {}),
      ...(deps.dispatch ? { dispatch: deps.dispatch } : {}),
    }),
  );

  app.route(
    "/admin/api/bench",
    createClaimsApi({ research: () => routing.research ?? null, store: deps.bench }),
  );

  app.notFound((c) =>
    c.json({ error: { message: `No route for ${c.req.method} ${new URL(c.req.url).pathname}.`, code: "invalid_request_error" } }, 404),
  );

  app.onError((error, c) => {
    const { status, body } = errorResponseBody(error);
    if (error instanceof GatewayError && "retryAfterMs" in error) {
      const retryAfter = Math.ceil(Number((error as GatewayError & { retryAfterMs: number }).retryAfterMs) / 1_000);
      c.header("Retry-After", String(Math.max(1, retryAfter)));
    }
    return c.json(body, status as ContentfulStatusCode);
  });

  return app;
}

/**
 * The OpenAI-compatible API (decision 0041): an access key (`sk-mr-…`) or any
 * credential the admin API accepts. Remote callers, such as through a tunnel,
 * need a key.
 */
async function authorizeApiCall(deps: AppDeps, c: Context): Promise<AccessKey | null> {
  const authorization = c.req.header("authorization");
  const bearer = authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length).trim() : null;
  if (bearer?.startsWith(ACCESS_KEY_PREFIX)) {
    const key = await deps.admin.findKeyByHash(await sha256Hex(bearer));
    if (!key) throw GatewayError.unauthorized("This access key is invalid or revoked.");
    return key;
  }
  const caller = await requireAdmin(deps, c);
  // These calls can spend the owner's money, and the logs behind them are the owner's.
  if (caller.role !== "admin") throw GatewayError.forbidden("This account cannot call models. Use an access key from the owner.");
  return null;
}

async function requireAdmin(deps: AppDeps, c: Context): Promise<Caller> {
  const authorization = c.req.header("authorization");
  const cookie = c.req.header("cookie") ?? "";
  const host = c.req.header("host") ?? "";
  const bearer = authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length).trim() : null;
  const service = deps.auth?.service ?? null;
  const configured = deps.config.auth.adminToken;

  const shared: Caller = { id: null, role: "admin" };

  assertCookieWriteAllowed(c, authorization, cookie, deps.config.auth.publicOrigin);

  if (service) {
    if (bearer) {
      try {
        const { sub, role } = await service.authenticate(bearer);
        // Everyone who sees the sign-in page can use the demo account, so from outside it opens the guide only.
        if (sub === deps.auth?.demoUserId) return isRemote(c, deps.config.runtime) ? { id: null, role: "member" } : { id: null, role };
        // A member's account is looked up each time, so removing a friend takes effect at once.
        if (role !== "admin") await service.profile(sub);
        return { id: sub, role };
      } catch (error) {
        // The old shared token stays a documented fallback during a migration.
        if (!configured || bearer !== configured) {
          throw GatewayError.unauthorized(error instanceof AuthError ? error.message : undefined);
        }
        return shared;
      }
    }
    const fromCookie = /(?:^|;\s*)mr_admin=([^;]+)/.exec(cookie)?.[1];
    if (configured && fromCookie === configured) return shared;
    throw GatewayError.unauthorized("Sign in to continue.");
  }

  if (configured) {
    const fromCookie = /(?:^|;\s*)mr_admin=([^;]+)/.exec(cookie)?.[1];
    if (bearer === configured || fromCookie === configured) return shared;
    throw GatewayError.unauthorized();
  }

  if (deps.config.runtime === "worker") {
    // Refuse to serve admin routes rather than exposing them unauthenticated.
    throw new GatewayError(
      "not_configured",
      "The admin API refuses to serve /admin/* on Workers until Cloudflare Access or ADMIN_TOKEN is configured.",
      503,
    );
  }

  if (!isLoopbackHost(host)) {
    throw GatewayError.forbidden("The admin API only accepts loopback connections in local mode.");
  }
  return shared;
}

/**
 * Cross-site write protection that does not punish CLI clients. A browser
 * always sends `Origin` on a state-changing request, so a foreign origin is
 * simply refused. A cookie-authenticated request with no `Origin` (curl, a
 * script) has to opt in with the custom header.
 */
function assertCookieWriteAllowed(c: Context, authorization: string | undefined, cookie: string, publicOrigin: string | null): void {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(c.req.method)) return;
  const origin = c.req.header("origin");
  const url = new URL(c.req.url);
  const host = c.req.header("host");
  // Next / wrangler dev can use localhost in the internal request URL even when
  // the browser connected to 127.0.0.1. Accept matching loopback Host headers.
  const sameLoopbackOrigin = Boolean(host) && isLoopbackHost(host!) && isLoopbackHost(url.host)
    && origin === url.protocol + "//" + host;
  if (origin && origin !== url.origin && !sameLoopbackOrigin && !(origin === publicOrigin && onPublicHost(c, publicOrigin))) {
    throw GatewayError.forbidden("Cross-origin admin requests are refused.");
  }
  const cookieAuth = !authorization && /(?:^|;\s*)(?:mr_admin|mr_rt|__Host-mr_rt)=/.test(cookie);
  if (cookieAuth && !origin && c.req.header("x-mr-csrf") !== "1") {
    throw GatewayError.forbidden("Cookie-authenticated writes need the x-mr-csrf: 1 header.");
  }
}

async function sessionFor(deps: AppDeps, c: Context): Promise<{ authenticated: boolean; authRequired: boolean }> {
  const service = deps.auth?.service ?? null;
  const authorization = c.req.header("authorization");
  const bearer = authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length).trim() : null;
  const cookie = c.req.header("cookie") ?? "";
  const configured = deps.config.auth.adminToken;
  const fromCookie = /(?:^|;\s*)mr_admin=([^;]+)/.exec(cookie)?.[1];

  if (service) {
    if (bearer) {
      try {
        await service.authenticate(bearer);
        return { authenticated: true, authRequired: true };
      } catch {
        // Fall through to the legacy checks below.
      }
    }
    if (configured && fromCookie === configured) return { authenticated: true, authRequired: true };
    return { authenticated: false, authRequired: true };
  }

  if (!configured) return { authenticated: deps.config.runtime === "local", authRequired: deps.config.runtime === "worker" };
  return { authenticated: fromCookie === configured, authRequired: true };
}

/** Maps our request log onto the documented OpenRouter generation shape. */
function toOpenRouterGeneration(request: RequestLog) {
  const createdAt = new Date(request.at).toISOString();
  return {
    id: request.id,
    upstream_id: null,
    total_cost: request.costUsd,
    cache_discount: null,
    upstream_inference_cost: null,
    created_at: createdAt,
    model: request.servedModel,
    upstream_model: request.servedModel,
    provider_name: request.providerName,
    latency: request.latencyMs,
    generation_time: request.latencyMs,
    finish_reason: request.status === "ok" ? "stop" : "error",
    tokens_prompt: request.promptTokens,
    tokens_completion: request.completionTokens,
    native_tokens_prompt: request.promptTokens,
    native_tokens_completion: request.completionTokens,
    num_media_prompt: 0,
    num_media_completion: 0,
    origin: "modelrouter",
    is_byok: false,
    usage: request.costUsd,
  };
}

async function readBody<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const raw = await c.req.json().catch(() => null);
  const parsed = schema.safeParse(raw ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw GatewayError.badRequest(issue?.message ?? "Invalid request body.", issue?.path.join("."));
  }
  return parsed.data;
}
