import { HttpResponse, delay, http } from "msw";
import {
  ENDPOINTS,
  MODELS,
  PROVIDERS,
  REQUESTS,
  buildTrace,
  endpointsForModel,
  getState,
  resetState,
  saveState,
} from "./data";
import type { BenchRun, BenchRunConfig, CatalogWatchStatus, DriftState, Model, Policy, RequestLog, RoutingTrace } from "@/lib/api/schemas";
import {
  benchSuiteSchema, benchTaskSchema, cascadeReportSchema, labelSummarySchema, preferenceLabelSchema, promptOptimizationInputSchema, promptSuggestInputSchema, promptSuggestResultSchema, promptTestLimitsSchema, LOCAL_PROMPT_TEST_LIMITS, promptHistorySchema, promptVersionsInputSchema, promptCarryOverInputSchema, promptCarryOverResultSchema, type PromptVersion, promptTestInputSchema, promptTestResultSchema, promptOptimizationSchema, smartRoutingSchema, simulationResultSchema, bestOfGradeInputSchema, bestOfGradeResultSchema,
  type PreferenceLabel, type PromptOptimizationInput,
} from "@/lib/api/schemas";
import { runPromptTest } from "../../../server/prompts/prompt-test";
import { suggestPromptVersions } from "../../../server/prompts/prompt-suggest";
import { runCarryOver } from "../../../server/prompts/prompt-carry-over";
import { pickCascadePair, replayCascade } from "../../../server/bench/stats/cascade";
import { winnerEligibility, type WinnerRule } from "../../../server/bench/winner-rules";
import { buildPreferenceIndex, labelInputSchema, MIN_PREFERENCE_COMPARISONS, PREFERENCE_WEIGHT, summarizeLabels } from "../../../server/labels/labels";
import { baselineRewrite } from "../../../server/router/prompt-optimize";
import { assessRequest } from "../../../server/router/assess";
import { classify } from "../../../server/router/classify";
import { guessWork } from "../../../server/router/work";
import {
  cloneMockRun,
  compareMockRun,
  controlMockRun,
  createMockRun,
  getMockItems,
  getMockRun,
  getMockSuite,
  listMockRuns,
  addMockSuite,
  listMockSuites,
  mockCounts,
  mockEstimate,
  mockProgress,
  reportMockRun,
  stepMockRun,
} from "./bench";

/** Prompt versions saved in this demo session. */
/** Demo routing rules from benchmark winners; kept for the session only. */
const demoWinnerRules: WinnerRule[] = [];
/** Demo drift schedules; the demo never runs them. */
const demoDriftSchedules: DriftState["schedules"] = [];

function mockWinner(run: BenchRun, candidate: string) {
  const items = getMockItems(run.id);
  const tasks = [...new Set(items.map((item) => item.taskId))].map((taskId) => ({ id: taskId, scorer: { kind: "none" } }));
  const keys = run.config.candidates.map((entry) => (entry.kind === "model" ? `model:${entry.modelId}` : `router:${entry.routerId}`));
  return winnerEligibility({ items: items as never, tasks: tasks as never, candidateKeys: keys, winnerKey: candidate, seed: run.config.sampleSeed });
}

const demoPromptVersions: PromptVersion[] = [];

const json = (data: unknown, status = 200) => HttpResponse.json(data as Record<string, unknown>, { status });

/** Worker deployments require an admin session; local mode is open on loopback. */
function denied(): Response | null {
  const state = getState();
  if (state.runtime === "worker" && !state.authenticated) {
    return json({ error: "unauthorized", message: "Sign in to continue." }, 401);
  }
  return null;
}

function idFromParam(value: string | readonly string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  return decodeURIComponent(String(raw ?? ""));
}

const liveRequests = new Map<string, RequestLog>();

function mockPromptRecommendations(input: PromptOptimizationInput) {
  const messages = [{ role: "user", content: input.prompt }];
  const hasImage = input.inputModalities?.includes("image");
  const assessment = assessRequest(messages, classify({
    messages, hasImages: hasImage, hasTools: input.usesTools, hasJsonSchema: input.structuredOutput,
  }), { modalities: input.inputModalities, maxTokens: input.max_tokens });
  const trace = buildTrace(getState().policy, { prompt: input.prompt, hasImage, usesTools: input.usesTools });
  const unique = new Map<string, RoutingTrace["selected"]>();
  for (const option of [trace.selected, ...trace.fallbacks]) {
    if (!unique.has(option.modelId)) unique.set(option.modelId, option);
  }
  const available = [...unique.values()].slice(0, 3).map((option) => ({
    modelId: option.modelId, modelName: option.modelName, providerId: option.providerId, providerName: option.providerName,
    configured: true, estimatedCostUsd: option.estimatedCostUsd,
    evidence: "catalog" as const, reasoning: [option.reason ?? "Fits the preview task."], surface: "gateway" as const,
    chance: null, points: 0,
  }));
  const first = available[0] ?? null;
  return {
    assessment, available, overall: available, native: [], notes: [], outside: null,
    work: { kind: input.work ?? guessWork(input.prompt), guessed: input.work === undefined },
    picks: (["best", "value", "free"] as const).map((kind) => ({ kind, option: kind === "free" ? null : first, note: kind === "free" ? "No local model is running. Start Ollama to get one." : null })),
  };
}

/** Demo picks live for the page session only; the demo never stores prompt text. */
const mockLabels = new Map<string, PreferenceLabel>();

const MOCK_ACCOUNT_EMAIL = "admin@modelrouter.dev";

/** Shape of the real `/admin/api/auth/*` success body, so the console parses it. */
function mockAuthSession(email = MOCK_ACCOUNT_EMAIL) {
  const now = Date.now();
  return {
    authenticated: true as const,
    tokenType: "Bearer" as const,
    accessToken: "mock.access.token",
    expiresIn: 900,
    expiresAt: now + 900_000,
    refreshExpiresAt: now + 7 * 24 * 60 * 60_000,
    user: { id: "usr_mock", email, role: "admin" as const },
  };
}

const bucketStart = (at: number, step: number) => Math.floor(at / step) * step;

function statsFor(range: "1h" | "24h" | "7d") {
  const span = range === "1h" ? 3_600_000 : range === "24h" ? 86_400_000 : 7 * 86_400_000;
  const since = Date.now() - span;
  const rows = REQUESTS.filter((r) => r.at >= since);
  const step = range === "1h" ? 60_000 : range === "24h" ? 3_600_000 : 6 * 3_600_000;
  const steps = Math.floor(span / step);
  const buckets = Array.from({ length: steps }, (_, i) => ({
    t: bucketStart(since + i * step, step),
    requests: 0,
    spend: 0,
    latency: 0,
    count: 0,
    errors: 0,
  }));
  for (const row of rows) {
    const idx = Math.min(steps - 1, Math.max(0, Math.floor((row.at - since) / step)));
    const bucket = buckets[idx]!;
    bucket.requests += 1;
    bucket.spend += row.costUsd;
    bucket.latency += row.latencyMs;
    bucket.count += 1;
    if (row.status === "error") bucket.errors += 1;
  }
  const spend = rows.reduce((sum, r) => sum + r.costUsd, 0);
  const latency = rows.length ? rows.reduce((sum, r) => sum + r.latencyMs, 0) / rows.length : 0;
  const errors = rows.filter((r) => r.status === "error").length;
  return {
    range,
    requests: rows.length,
    spendUsd: Number(spend.toFixed(4)),
    avgLatencyMs: Math.round(latency),
    errorRate: rows.length ? errors / rows.length : 0,
    requestSeries: buckets.map((b) => ({ t: b.t, v: b.requests })),
    spendSeries: buckets.map((b) => ({ t: b.t, v: Number(b.spend.toFixed(4)) })),
    latencySeries: buckets.map((b) => ({ t: b.t, v: b.count ? Math.round(b.latency / b.count) : 0 })),
  };
}

function matchesModel(model: Model, params: URLSearchParams): boolean {
  const q = params.get("q")?.trim().toLowerCase();
  if (q && !`${model.author}/${model.slug}`.includes(q)) return false;
  if (params.get("ready") === "1" && !model.ready) return false;
  if (params.get("free") === "1" && model.inputPricePerMTok !== 0) return false;
  if (params.get("tools") === "1" && !model.capabilities.includes("tools")) return false;
  if (params.get("vision") === "1" && !model.capabilities.includes("vision")) return false;
  if (params.get("reasoning") === "1" && !model.capabilities.includes("reasoning")) return false;
  const provider = params.get("provider");
  if (provider && !endpointsForModel(model.id).some((e) => e.providerId === provider)) return false;
  return true;
}

function sortModels(models: Model[], sort: string): Model[] {
  const copy = [...models];
  switch (sort) {
    case "price":
      return copy.sort((a, b) => a.inputPricePerMTok - b.inputPricePerMTok || a.outputPricePerMTok - b.outputPricePerMTok);
    case "context":
      return copy.sort((a, b) => b.contextWindow - a.contextWindow);
    case "newest":
      return copy.sort((a, b) => b.releasedAt - a.releasedAt);
    default:
      return copy.sort((a, b) => Number(b.ready) - Number(a.ready) || a.id.localeCompare(b.id));
  }
}

const CORS_REPLY =
  "CORS is a browser rule that lets a server declare which origins may read its responses. " +
  "It protects users by stopping other sites from reading authenticated responses without permission.";

/**
 * The playground runs without a local model for now. These replies keep the
 * demo useful: greetings and common simple prompts get an answer that matches
 * what was asked, while anything else says plainly that a live model is needed.
 * The CORS paragraph stays exact because the end-to-end flows assert it.
 */
function mockReply(prompt: string): string {
  const trimmed = prompt.trim();
  const p = trimmed.toLowerCase();

  if (
    /^(hi|hello|hey|yo|hiya|howdy|good (morning|afternoon|evening))\b/.test(p) ||
    /^say (hi|hello)\b/.test(p)
  ) {
    return "Hi! I'm the playground's mock responder. Ask me about CORS, routing, model choice, or a short TypeScript question.";
  }
  if (/\bhow are you\b/.test(p)) {
    return "Doing well, thanks — ready to explain routing or answer a short coding question.";
  }
  if (/\b(who are you|your name)\b/.test(p)) {
    return "I'm the Adaptive ModelPilot playground's mock responder. A real model will take over once one is connected.";
  }
  if (/\b(what can you do|what do you do)\b/.test(p)) {
    return "In this demo I can explain CORS, routing and model selection, or show a small TypeScript example. Live model calls come next.";
  }
  if (/\b(thanks|thank you)\b/.test(p)) {
    return "You're welcome! Ask another question whenever you're ready.";
  }
  if (/\bjoke\b/.test(p)) {
    return "Why did the request cross the road? To get to the other provider after a 429.";
  }
  if (p.includes("cors")) return CORS_REPLY;
  if (p.includes("debounce")) {
    return [
      "A debounce waits until calls stop before running the function once. Here is a small strict-TypeScript version:",
      "",
      "```ts",
      "function debounce<T extends (...args: never[]) => void>(fn: T, ms: number) {",
      "  let timer: ReturnType<typeof setTimeout> | undefined;",
      "  return (...args: Parameters<T>) => {",
      "    clearTimeout(timer);",
      "    timer = setTimeout(() => fn(...args), ms);",
      "  };",
      "}",
      "```",
    ].join("\n");
  }
  if (p.includes("routing") || p.includes("router") || p.includes("model choice") || p.includes("model selection")) {
    return "Static routing scores reachable endpoints on price, context, capabilities and measured stats, then tries the best one and falls back in order. The playground's \"Why this model?\" sheet shows that same trace.";
  }
  if (p.includes("typescript") || p.includes("type error")) {
    return "In strict TypeScript, narrow the value before using it: check for `undefined`, add a default, or model the missing state explicitly. That keeps the error at the boundary instead of inside render code.";
  }
  if (/\b(error|undefined|typeerror)\b/.test(p)) {
    return "That error usually means a value was `undefined` when a property was read. Guard it before the access, or default it to an empty value, then retry.";
  }
  if (/^(what is|what's|who is|where is|define)\b/.test(p)) {
    return `The mock gateway can't look that up yet, so no live model was called. Connect a provider and the same prompt will be routed to one. (You asked: “${trimmed}”.)`;
  }
  return `You said: “${trimmed}”. This demo has no local model yet, so the reply is generated by the mock gateway; the routing trace above still shows how a real request would be planned.`;
}

const SAMPLE_MOVE: CatalogWatchStatus["held"][number] = {
  id: "address|example|2", kind: "address", subject: "Example Cloud", before: "https://api.example.com/v1", after: "https://new.example.com/v1", usedFrom: null,
};
const watchState = { auto: true, held: [SAMPLE_MOVE] };
function catalogWatch(): CatalogWatchStatus {
  const { catalogUpdatedAt, runtime } = getState();
  return {
    available: runtime !== "worker", auto: watchState.auto, checking: false, checkedAt: catalogUpdatedAt, canGoBack: true, unlisted: [], held: watchState.held,
    sources: ["Epoch AI", "models.dev", "OpenRouter"].map((name) => ({ name, ok: true, message: "" })),
    news: MODELS.slice(0, 2).map((model, at) => ({
      modelId: model.id, name: model.name, maker: model.id.split("/")[0]!, released: "2026-12-21", seenAt: catalogUpdatedAt,
      suggestedFor: at === 0 ? ["coding"] : [], evidence: at === 0 ? "published" as const : "estimated" as const, pricePerMTok: { input: 1, output: 5 },
    })),
  };
}

export const handlers = [
  /* ---------------------------------------------------------------- */
  /* Status and stats                                                  */
  /* ---------------------------------------------------------------- */
  http.get("/admin/api/status", async () => {
    await delay(120);
    const state = getState();
    const keyed = PROVIDERS.filter((p) => p.keySet || state.providerKeys[p.id]);
    const degraded = PROVIDERS.filter((p) => p.status === "degraded").length;
    return json({
      runtime: state.runtime,
      version: "0.9.3",
      catalogVersion: state.catalogVersion,
      catalogUpdatedAt: state.catalogUpdatedAt,
      catalogSize: MODELS.length,
      health: keyed.length === 0 ? "setup_needed" : degraded >= 3 ? "degraded" : "running",
      authRequired: state.runtime === "worker",
      adminTokenConfigured: true,
      baseUrl: "http://localhost:8787/api/v1",
    });
  }),

  http.get("/admin/api/stats", async ({ request }) => {
    await delay(180);
    const range = (new URL(request.url).searchParams.get("range") ?? "24h") as "1h" | "24h" | "7d";
    return json(statsFor(range));
  }),

  http.get("/admin/api/session", async () => {
    const state = getState();
    return json({ authenticated: state.authenticated, authRequired: state.runtime === "worker" });
  }),

  http.post("/admin/api/auth/login", async ({ request }) => {
    const body = (await request.json()) as { email?: string; password?: string };
    await delay(300);
    if (!body.email || !body.password || body.password.length < 4) {
      return json(
        { error: { message: "That email and password do not match.", code: "invalid_credentials", type: "authentication_error" } },
        401,
      );
    }
    saveState({ ...getState(), authenticated: true });
    return json(mockAuthSession(body.email));
  }),

  http.post("/admin/api/auth/refresh", async () => {
    if (!getState().authenticated) {
      return json(
        { error: { message: "Sign in to continue.", code: "token_missing", type: "authentication_error" } },
        401,
      );
    }
    return json(mockAuthSession());
  }),

  http.post("/admin/api/auth/logout", async () => {
    saveState({ ...getState(), authenticated: false });
    return json({ authenticated: false, authRequired: getState().runtime === "worker", revoked: 1 });
  }),

  // Test data, not a secret: the mock exists so the landing-to-console demo
  // flow can run without a database. The real endpoint still 404s unless
  // DEMO_MODE is configured on the server.
  http.get("/admin/api/auth/demo-credentials", () =>
    json({
      enabled: true,
      credentials: { email: "demo@modelrouter.local", password: "demo-password" },
      warning: "Mock demo account. Demo mode is refused in production.",
    }),
  ),

  // Legacy shared-token sign-in, kept for existing installs and older scripts.
  http.post("/admin/api/login", async ({ request }) => {
    const body = (await request.json()) as { token?: string };
    await delay(300);
    const state = getState();
    if (!body.token || body.token.trim().length < 4) {
      return json({ error: "invalid_token", message: "That token is not valid." }, 401);
    }
    saveState({ ...state, authenticated: true });
    return json({ authenticated: true, authRequired: true });
  }),

  http.post("/admin/api/logout", async () => {
    saveState({ ...getState(), authenticated: false });
    return json({ authenticated: false, authRequired: getState().runtime === "worker" });
  }),

  /* ---------------------------------------------------------------- */
  /* Providers                                                         */
  /* ---------------------------------------------------------------- */
  http.get("/admin/api/providers", async () => {
    await delay(160);
    const state = getState();
    return json(
      PROVIDERS.map((provider) => {
        const savedKey = state.providerKeys[provider.id];
        return {
          ...provider,
          keySet: provider.keySet || Boolean(savedKey),
          keyTail: savedKey ? `…${savedKey.slice(-4)}` : provider.keyTail,
          status: savedKey ? "ready" : provider.status,
        };
      }),
    );
  }),

  http.get("/admin/api/providers/local-detect", async () => {
    await delay(400);
    return json([
      { id: "ollama", name: "Ollama", detected: true, modelCount: 4, baseUrl: "http://127.0.0.1:11434" },
      { id: "lmstudio", name: "LM Studio", detected: true, modelCount: 2, baseUrl: "http://127.0.0.1:1234" },
      { id: "vllm", name: "vLLM", detected: false, modelCount: 0, baseUrl: "http://127.0.0.1:8000" },
    ]);
  }),

  http.post("/admin/api/providers/:id/test", async ({ params }) => {
    const auth = denied();
    if (auth) return auth;
    await delay(700);
    const id = idFromParam(params.id);
    const provider = PROVIDERS.find((p) => p.id === id);
    if (!provider) return json({ error: "not_found", message: "Provider not found." }, 404);
    const state = getState();
    const ok = provider.status !== "missing_key" || Boolean(state.providerKeys[id]);
    saveState({ ...state, providerTests: { ...state.providerTests, [id]: Date.now() } });
    return json({
      ok,
      latencyMs: Math.round(180 + Math.random() * 700),
      message: ok ? `${provider.name} answered a one-token request.` : "No key set. Add one to test this provider.",
    });
  }),

  http.put("/admin/api/providers/:id/key", async ({ params, request }) => {
    const auth = denied();
    if (auth) return auth;
    const state = getState();
    if (state.runtime === "worker") {
      return json(
        { error: "worker_secret", message: "Worker keys are set with `wrangler secret put`, not from the console." },
        400,
      );
    }
    const body = (await request.json()) as { key?: string };
    const id = idFromParam(params.id);
    if (!body.key || body.key.trim().length < 8) {
      return json({ error: "invalid_key", message: "Enter a key with at least 8 characters." }, 400);
    }
    await delay(400);
    saveState({ ...state, providerKeys: { ...state.providerKeys, [id]: body.key.trim() } });
    // Write-only: the response never echoes the key back.
    return json({ ok: true, tail: `…${body.key.trim().slice(-4)}` });
  }),

  /* ---------------------------------------------------------------- */
  /* Models                                                            */
  /* ---------------------------------------------------------------- */
  http.get("/admin/api/models", async ({ request }) => {
    await delay(220);
    const params = new URL(request.url).searchParams;
    let filtered = sortModels(MODELS.filter((m) => matchesModel(m, params)), params.get("sort") ?? "relevance");
    // Like real discovery, models named after the local provider (ollama/…) lead its list.
    const provider = params.get("provider");
    if (provider && PROVIDERS.some((entry) => entry.id === provider && entry.kind === "local")) {
      const own = (model: Model) => model.id.startsWith(`${provider}/`);
      filtered = [...filtered.filter(own), ...filtered.filter((model) => !own(model))];
    }
    const offset = Number(params.get("cursor") ?? 0);
    const limit = Math.min(Number(params.get("limit") ?? 80), 500);
    const items = filtered.slice(offset, offset + limit);
    return json({
      items,
      total: filtered.length,
      nextCursor: offset + limit < filtered.length ? String(offset + limit) : null,
    });
  }),

  http.get("/admin/api/models/:id", async ({ params }) => {
    await delay(120);
    const id = idFromParam(params.id);
    const model = MODELS.find((m) => m.id === id);
    if (!model) return json({ error: "not_found", message: "Model not found." }, 404);
    return json(model);
  }),

  http.get("/admin/api/models/:id/endpoints", async ({ params }) => {
    await delay(150);
    const id = idFromParam(params.id);
    const model = MODELS.find((m) => m.id === id);
    if (!model) return json({ error: "not_found", message: "Model not found." }, 404);
    return json(endpointsForModel(id));
  }),

  http.post("/admin/api/models/:id/test", async ({ params }) => {
    const auth = denied();
    if (auth) return auth;
    await delay(650);
    const id = idFromParam(params.id);
    const endpoint = endpointsForModel(id)[0];
    if (!endpoint) return json({ error: "not_found", message: "No provider option for this model." }, 404);
    return json({
      ok: true,
      latencyMs: Math.round(160 + Math.random() * 500),
      message: `1 token from ${endpoint.providerName}.`,
    });
  }),

  http.get("/admin/api/catalog/export", async () => {
    await delay(180);
    const state = getState();
    return json({
      exportedAt: Date.now(),
      catalogVersion: state.catalogVersion,
      generatedAt: state.catalogUpdatedAt,
      source: {
        name: "models.dev",
        url: "https://models.dev/api.json",
        license: "MIT",
        attribution: "Mock catalog for the console.",
      },
      counts: { providers: PROVIDERS.length, models: MODELS.length, endpoints: ENDPOINTS.length },
      providers: [...PROVIDERS].sort((a, b) => a.name.localeCompare(b.name)),
      models: MODELS,
      endpoints: ENDPOINTS,
    });
  }),

  /* ---------------------------------------------------------------- */
  /* Routing                                                           */
  /* ---------------------------------------------------------------- */
  http.get("/admin/api/routing/policy", async () => {
    await delay(140);
    return json(getState().policy);
  }),

  http.put("/admin/api/routing/policy", async ({ request }) => {
    const auth = denied();
    if (auth) return auth;
    const body = (await request.json()) as Policy;
    await delay(250);
    const state = getState();
    const next: Policy = { ...body, updatedAt: Date.now() };
    saveState({
      ...state,
      policy: next,
      versions: [
        { id: `ver-${Date.now()}`, createdAt: Date.now(), policy: next, note: "Saved from Routing" },
        ...state.versions,
      ].slice(0, 10),
    });
    return json(next);
  }),

  http.get("/admin/api/routing/versions", async () => {
    await delay(120);
    return json(getState().versions);
  }),

  http.post("/admin/api/routing/restore", async ({ request }) => {
    const auth = denied();
    if (auth) return auth;
    const body = (await request.json()) as { id: string };
    const state = getState();
    const version = state.versions.find((v) => v.id === body.id);
    if (!version) return json({ error: "not_found", message: "That version is gone." }, 404);
    const next: Policy = { ...version.policy, updatedAt: Date.now() };
    saveState({ ...state, policy: next });
    return json(next);
  }),

  http.post("/admin/api/routing/explain", async ({ request }) => {
    await delay(320);
    const body = (await request.json()) as { prompt?: string; hasImage?: boolean; usesTools?: boolean };
    return json(buildTrace(getState().policy, { prompt: body.prompt ?? "", hasImage: body.hasImage, usesTools: body.usesTools }));
  }),

  http.get("/admin/api/prompts/limits", () => {
    const auth = denied();
    if (auth) return auth;
    // The demo behaves like the local gateway: larger tests and one local editor.
    return json(promptTestLimitsSchema.parse({
      ...LOCAL_PROMPT_TEST_LIMITS, editors: [{ model: "qwen3.5:2b", digest: null }], defaultEditor: "qwen3.5:2b",
    }));
  }),

  http.get("/admin/api/prompts/history", () => {
    const auth = denied();
    if (auth) return auth;
    return json(promptHistorySchema.parse({ versions: demoPromptVersions }));
  }),

  http.post("/admin/api/prompts/history", async ({ request }) => {
    const auth = denied();
    if (auth) return auth;
    const parsed = promptVersionsInputSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return json({ error: "invalid_request", message: parsed.error.issues[0]?.message ?? "Invalid request." }, 400);
    const now = Date.now();
    const versions = parsed.data.versions.map((version, index) => ({
      ...version, id: `demo-version-${now}-${index}`, createdAt: now + index, family: parsed.data.family,
    }));
    demoPromptVersions.unshift(...versions.reverse());
    return json(promptHistorySchema.parse({ versions }), 201);
  }),

  http.delete("/admin/api/prompts/history/:id", ({ params }) => {
    const auth = denied();
    if (auth) return auth;
    const at = demoPromptVersions.findIndex((version) => version.id === params.id);
    if (at < 0) return json({ error: "not_found", message: "No saved version with that id." }, 404);
    demoPromptVersions.splice(at, 1);
    return json({ ok: true });
  }),

  http.post("/admin/api/prompts/carry-over", async ({ request }) => {
    const auth = denied();
    if (auth) return auth;
    const parsed = promptCarryOverInputSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return json({ error: "invalid_request", message: parsed.error.issues[0]?.message ?? "Invalid request." }, 400);
    await delay(400);
    // The demo models echo the prompt, like the demo test.
    const demo = { providerId: "demo", pricing: { promptPico: 0, completionPico: 0 }, contextLength: 32_768 };
    const result = await runCarryOver({ ...parsed.data, maxTokens: parsed.data.maxTokens ?? 256 }, {
      executor: { execute: async (call) => ({
        output: call.messages.at(-1)?.content ?? "", finishReason: "stop", servedModel: call.candidate.kind === "model" ? call.candidate.modelId : "demo",
        ttfbMs: 5, totalMs: 20, tokensIn: 10, tokensOut: 10, costPico: 0,
      }) },
      endpointFor: () => demo,
    });
    return json(promptCarryOverResultSchema.parse(result));
  }),

  http.post("/admin/api/prompts/suggest", async ({ request }) => {
    const auth = denied();
    if (auth) return auth;
    const parsed = promptSuggestInputSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return json({ error: "invalid_request", message: parsed.error.issues[0]?.message ?? "Invalid request." }, 400);
    await delay(300);
    // The demo editor adds one framing sentence; the real one is the local Qwen model.
    const result = await suggestPromptVersions(parsed.data, {
      model: "qwen3.5:2b", digest: null,
      optimize: async (input) => ({
        optimizedPrompt: input.style === "concise" ? `Answer: ${input.prompt.trim()}`
          : input.style === "structured" ? `Task: answer the request.\nRequest: ${input.prompt.trim()}`
          : `Answer the request below accurately.\n\n${input.prompt.trim()}`,
        changes: [input.style === "structured" ? "Demo editor: split it into labeled parts." : "Demo editor: stated the goal before the request."],
        clarifyingQuestion: null, source: "ollama", model: "demo", notes: [],
      }),
      // The demo fix adds one general rule; the real one reads the failed answers.
      repair: async (input) => ({
        optimizedPrompt: `${input.prompt.trim()}\n\nGive the answer itself, in the form the request asks for.`,
        changes: ["Demo editor: asked for the answer in the requested form."],
        clarifyingQuestion: null, source: "ollama", model: "demo", notes: [],
      }),
    });
    return json(promptSuggestResultSchema.parse(result));
  }),

  http.post("/admin/api/prompts/test", async ({ request }) => {
    const auth = denied();
    if (auth) return auth;
    const parsed = promptTestInputSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return json({ error: "invalid_request", message: parsed.error.issues[0]?.message ?? "Invalid prompt test." }, 400);
    await delay(400);
    // The demo model echoes the prompt it receives, so "contains" checks pass when the variant includes the answer.
    // The demo grader passes an answer that contains the expected text; real graders read for meaning.
    const demo = { providerId: "demo", pricing: { promptPico: 0, completionPico: 0 }, contextLength: 32_768 };
    const result = await runPromptTest(parsed.data, demo, {
      execute: async (call) => {
        const grading = call.messages[0]?.role === "system";
        const user = call.messages.at(-1)?.content ?? "";
        const expected = /EXPECTED ANSWER: (.*)/.exec(user)?.[1]?.replace(/^"|"$/g, "") ?? "";
        const answer = user.split("CANDIDATE ANSWER:\n")[1] ?? "";
        const pass = expected !== "" && answer.toLowerCase().includes(expected.toLowerCase());
        const output = grading
          ? JSON.stringify({ score: pass ? 5 : 1, pass, rationale: `Demo grader: the answer ${pass ? "includes" : "does not include"} the reference.` })
          : call.messages.map((message) => message.content).join("\n");
        return { output, finishReason: "stop", servedModel: call.candidate.kind === "model" ? call.candidate.modelId : "demo",
          ttfbMs: 40, totalMs: 120, tokensIn: 0, tokensOut: 0, costPico: 0 };
      },
    }, parsed.data.check === "judge" ? demo : undefined);
    return json(promptTestResultSchema.parse(result));
  }),

  http.post("/admin/api/labels", async ({ request }) => {
    const auth = denied();
    if (auth) return auth;
    const parsed = labelInputSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return json({ error: "invalid_request", message: parsed.error.issues[0]?.message ?? "Invalid label." }, 400);
    const input = parsed.data;
    const label = preferenceLabelSchema.parse({
      id: input.id, createdAt: Date.now(), promptHash: "demo", task: "general",
      candidates: input.candidates.map((candidate) => ({ modelId: candidate.modelId, providerId: candidate.providerId ?? null })),
      winnerModelId: input.winnerModelId, prompt: null,
    });
    mockLabels.set(label.id, label);
    return json(label, 201);
  }),

  http.delete("/admin/api/labels/:id", async ({ params }) => {
    const auth = denied();
    if (auth) return auth;
    const removed = mockLabels.delete(String(params.id));
    return removed ? json({ ok: true }) : json({ error: "not_found", message: "Label not found." }, 404);
  }),

  http.get("/admin/api/labels/summary", async () => {
    const labels = [...mockLabels.values()];
    return json(labelSummarySchema.parse({
      labels: labels.length, minComparisons: MIN_PREFERENCE_COMPARISONS, weight: PREFERENCE_WEIGHT,
      rows: summarizeLabels(buildPreferenceIndex(labels)),
    }));
  }),

  http.post("/admin/api/routing/recommend", async ({ request }) => {
    const auth = denied();
    if (auth) return auth;
    await delay(250);
    const parsed = promptOptimizationInputSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return json({ error: "invalid_request", message: "Enter a prompt to get recommendations." }, 400);
    return json(smartRoutingSchema.parse(mockPromptRecommendations(parsed.data)));
  }),

  // The demo has no accounts, so nothing can be saved.
  http.get("/admin/api/guide/me", () => denied() ?? json({ canSave: false, consent: null, saved: 0 })),

  http.post("/admin/api/routing/optimize", async ({ request }) => {
    const auth = denied();
    if (auth) return auth;
    await delay(250);
    const parsed = promptOptimizationInputSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return json({ error: "invalid_request", message: "Enter a valid draft to optimize." }, 400);
    const input = parsed.data;
    const rewrite = baselineRewrite(input, "The demo uses the basic editing preview.");
    const original = mockPromptRecommendations(input);
    const optimized = mockPromptRecommendations({
      ...input, prompt: rewrite.optimizedPrompt, structuredOutput: original.assessment.structuredOutput,
    });
    return json(promptOptimizationSchema.parse({ ...rewrite, original, optimized }));
  }),

  /* ---------------------------------------------------------------- */
  /* Requests                                                          */
  /* ---------------------------------------------------------------- */
  http.get("/admin/api/requests", async ({ request }) => {
    const params = new URL(request.url).searchParams;
    const state = getState();
    const range = params.get("range") ?? "24h";
    const span = range === "1h" ? 3_600_000 : range === "7d" ? 7 * 86_400_000 : 86_400_000;
    const since = Date.now() - span;
    let rows = REQUESTS.filter((r) => r.at >= since);
    const status = params.get("status");
    if (status === "ok" || status === "error") rows = rows.filter((r) => r.status === status);
    const model = params.get("model");
    if (model) rows = rows.filter((r) => r.servedModel.includes(model));
    const provider = params.get("provider");
    if (provider) rows = rows.filter((r) => r.providerId === provider);
    const offset = Number(params.get("cursor") ?? 0);
    const limit = Math.min(Number(params.get("limit") ?? 50), 200);
    const items = rows.slice(offset, offset + limit).map((r) => ({
      ...r,
      trace: null,
      prompt: state.settings.storePrompts ? r.prompt : null,
      response: state.settings.storePrompts ? r.response : null,
    }));
    return json({ items, total: rows.length, nextCursor: offset + limit < rows.length ? String(offset + limit) : null });
  }),

  http.delete("/admin/api/requests", async () => {
    const auth = denied();
    if (auth) return auth;
    await delay(500);
    REQUESTS.length = 0;
    liveRequests.clear();
    return json({ ok: true });
  }),

  http.get("/admin/api/requests/:id", async ({ params }) => {
    const id = idFromParam(params.id);
    const state = getState();
    const row = liveRequests.get(id) ?? REQUESTS.find((r) => r.id === id);
    if (!row) return json({ error: "not_found", message: "That request is no longer stored." }, 404);
    return json({
      ...row,
      prompt: state.settings.storePrompts ? row.prompt : null,
      response: state.settings.storePrompts ? row.response : null,
    });
  }),

  /* ---------------------------------------------------------------- */
  /* Access keys                                                       */
  /* ---------------------------------------------------------------- */
  http.get("/admin/api/keys", async () => {
    await delay(140);
    return json(getState().keys);
  }),

  http.post("/admin/api/keys", async ({ request }) => {
    const auth = denied();
    if (auth) return auth;
    const body = (await request.json()) as { name?: string; note?: string; privacy?: "any" | "zdr" | "local"; defaultRoute?: string | null; monthlyCapUsd?: number | null };
    if (!body.name?.trim()) return json({ error: "invalid", message: "Give the key a name." }, 400);
    await delay(250);
    const state = getState();
    const secret = `sk-mr-${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 10)}`;
    const key = {
      id: `key-${Date.now()}`,
      name: body.name.trim(),
      note: body.note?.trim() || null,
      prefix: secret.slice(0, 12),
      createdAt: Date.now(),
      lastUsedAt: null,
      privacy: body.privacy ?? "any",
      defaultRoute: body.defaultRoute ?? null,
      monthlyCapUsd: body.monthlyCapUsd ?? null,
    };
    saveState({ ...state, keys: [key, ...state.keys], keySecrets: { ...state.keySecrets, [key.id]: secret } });
    return json({ key, secret });
  }),

  http.delete("/admin/api/keys/:id", async ({ params }) => {
    const auth = denied();
    if (auth) return auth;
    const state = getState();
    saveState({ ...state, keys: state.keys.filter((k) => k.id !== idFromParam(params.id)) });
    return json({ ok: true });
  }),

  /* ---------------------------------------------------------------- */
  /* Settings                                                          */
  /* ---------------------------------------------------------------- */
  http.get("/admin/api/settings", async () => {
    await delay(120);
    return json(getState().settings);
  }),

  http.put("/admin/api/settings", async ({ request }) => {
    const auth = denied();
    if (auth) return auth;
    const body = (await request.json()) as Partial<ReturnType<typeof getState>["settings"]>;
    await delay(200);
    const state = getState();
    const settings = { ...state.settings, ...body };
    saveState({ ...state, settings });
    return json(settings);
  }),

  /* ---------------------------------------------------------------- */
  /* Catalog + dev utilities                                           */
  /* ---------------------------------------------------------------- */
  http.get("/admin/api/catalog/watch", async () => denied() ?? json(catalogWatch())),
  http.post("/admin/api/catalog/watch/decide", async ({ request }) => {
    const { id } = (await request.json()) as { id: string };
    watchState.held = watchState.held.filter((change) => change.id !== id);
    return denied() ?? json(catalogWatch());
  }),
  http.post("/admin/api/catalog/watch/back", async () => { watchState.auto = false; return denied() ?? json(catalogWatch()); }),
  http.post("/admin/api/catalog/watch/auto", async ({ request }) => {
    watchState.auto = ((await request.json()) as { on: boolean }).on;
    return denied() ?? json(catalogWatch());
  }),

  http.post("/admin/api/catalog/refresh", async () => {
    const auth = denied();
    if (auth) return auth;
    await delay(900);
    const state = getState();
    if (state.runtime === "worker") {
      return json({ error: "worker_catalog", message: "The catalog is updated by your deploy on Workers." }, 400);
    }
    const next = {
      ...state,
      catalogUpdatedAt: Date.now(),
      catalogVersion: new Date().toISOString().slice(0, 10).replace(/-/g, "."),
    };
    saveState(next);
    return json({ catalogVersion: next.catalogVersion, catalogUpdatedAt: next.catalogUpdatedAt, size: MODELS.length });
  }),

  http.post("/admin/api/dev/runtime", async ({ request }) => {
    const body = (await request.json()) as { runtime?: "local" | "worker" };
    const state = getState();
    const runtime = body.runtime === "worker" ? "worker" : "local";
    saveState({ ...state, runtime, authenticated: false });
    return json({ runtime });
  }),

  http.post("/admin/api/dev/reset", async () => {
    resetState();
    return json({ ok: true });
  }),

  /* ---------------------------------------------------------------- */
  /* Benchmarks                                                        */
  /* ---------------------------------------------------------------- */
  http.get("/admin/api/bench/suites", async () => {
    await delay(120);
    return json(listMockSuites());
  }),

  http.get("/admin/api/bench/suites/registry", () => json([])),

  http.post("/admin/api/bench/suites", async ({ request }) => {
    const body = (await request.json().catch(() => null)) as { name?: string; description?: string; tasks?: unknown[] } | null;
    if (!body?.name || !Array.isArray(body.tasks) || body.tasks.length === 0) {
      return json({ error: "invalid_request", message: "Provide tasks or a file to parse." }, 400);
    }
    const tasks = body.tasks.map((task) => benchTaskSchema.omit({ id: true, suiteId: true, index: true }).parse(task));
    return json(benchSuiteSchema.parse(addMockSuite({ name: body.name, description: body.description ?? "", tasks })), 201);
  }),

  http.get("/admin/api/bench/suites/:id", async ({ params }) => {
    const detail = getMockSuite(idFromParam(params.id));
    if (!detail) return json({ error: "not_found", message: "Task set not found." }, 404);
    return json(detail);
  }),

  http.get("/admin/api/bench/runs", async () => {
    await delay(120);
    return json(listMockRuns());
  }),

  http.get("/admin/api/bench/runs/:id", async ({ params }) => {
    const id = idFromParam(params.id);
    const run = getMockRun(id);
    if (!run) return json({ error: "not_found", message: "Benchmark not found." }, 404);
    // The console drives mock runs itself, so the mock reports the client driver.
    return json({ run, counts: mockCounts(id), progressPct: mockProgress(id), driver: "client" });
  }),

  http.get("/admin/api/bench/claims", async ({ request }) => {
    await delay(120);
    const category = new URL(request.url).searchParams.get("category") ?? "code";
    const models = [
      { id: "openai/gpt-4o-mini", tier: "small", affinity: 0.71, evidence: "B", measured: { runs: 2, score: 0.567 } },
      { id: "meta/llama-3.3-70b", tier: "large", affinity: 0.62, evidence: "B", measured: { runs: 1, score: 0.217 } },
      { id: "anthropic/claude-3.5-haiku", tier: "small", affinity: 0.68, evidence: "C", measured: null },
      { id: "anthropic/claude-3.5-sonnet", tier: "large", affinity: 0.8, evidence: "C", measured: null },
      { id: "google/gemini-1.5-pro", tier: "large", affinity: 0.74, evidence: "D", measured: null },
      { id: "mistral/mistral-large", tier: "large", affinity: 0.6, evidence: "C", measured: null },
    ];
    return json({
      category,
      version: "research-mock",
      generatedAt: new Date(0).toISOString(),
      total: models.length,
      shown: models.length,
      evidence: { A: 0, B: 2, C: 3, D: 1, none: 0 },
      measuredLocally: 2,
      supported: 2,
      note: `2 of ${models.length} claims rest on measured evidence. A/B are measured, C/D are priors.`,
      models,
    });
  }),

  http.post("/admin/api/bench/runs", async ({ request }) => {
    const auth = denied();
    if (auth) return auth;
    const body = (await request.json()) as BenchRunConfig & { dryRun?: boolean };
    if (!body.candidates?.length) return json({ error: "invalid", message: "Add at least one model to compare." }, 400);
    if (!body.budgetUsd || body.budgetUsd <= 0) {
      return json({ error: "invalid", message: "A spending limit is required." }, 400);
    }
    await delay(300);
    if (body.dryRun) {
      const estimate = mockEstimate(body);
      return json({ dryRun: true, estimate, defaultBudgetUsd: Math.max(0.01, Number((estimate.estimatedUsd * 1.5).toFixed(4))) });
    }
    const run: BenchRun = createMockRun(body);
    return json(run, 201);
  }),

  http.post("/admin/api/bench/runs/:id/start", async ({ params }) => {
    const run = controlMockRun(idFromParam(params.id), "start");
    if (!run) return json({ error: "not_found", message: "Benchmark not found." }, 404);
    return json(run);
  }),

  http.post("/admin/api/bench/runs/:id/step", async ({ params }) => {
    const result = stepMockRun(idFromParam(params.id));
    if (!result) return json({ error: "not_found", message: "Benchmark not found." }, 404);
    return json(result);
  }),

  http.post("/admin/api/bench/runs/:id/pause", async ({ params }) => {
    const run = controlMockRun(idFromParam(params.id), "pause");
    return run ? json(run) : json({ error: "not_found", message: "Benchmark not found." }, 404);
  }),

  http.post("/admin/api/bench/runs/:id/resume", async ({ params }) => {
    const run = controlMockRun(idFromParam(params.id), "resume");
    return run ? json(run) : json({ error: "not_found", message: "Benchmark not found." }, 404);
  }),

  http.post("/admin/api/bench/runs/:id/cancel", async ({ params }) => {
    const run = controlMockRun(idFromParam(params.id), "cancel");
    return run ? json(run) : json({ error: "not_found", message: "Benchmark not found." }, 404);
  }),

  http.post("/admin/api/bench/runs/:id/finalize", async ({ params }) => {
    const run = controlMockRun(idFromParam(params.id), "finalize");
    return run ? json(run) : json({ error: "not_found", message: "Benchmark not found." }, 404);
  }),

  http.post("/admin/api/bench/runs/:id/clone", async ({ params }) => {
    const run = cloneMockRun(idFromParam(params.id));
    return run ? json(run, 201) : json({ error: "not_found", message: "Benchmark not found." }, 404);
  }),

  http.get("/admin/api/bench/runs/:id/items", async ({ params, request }) => {
    const id = idFromParam(params.id);
    if (!getMockRun(id)) return json({ error: "not_found", message: "Benchmark not found." }, 404);
    const url = new URL(request.url);
    const filter = url.searchParams.get("filter") ?? "all";
    const candidate = url.searchParams.get("candidate");
    const items = getMockItems(id).filter((item) => {
      if (candidate && item.candidateKey !== candidate) return false;
      if (filter === "wrong") return item.state === "done" && item.score !== null && item.score < 1;
      if (filter === "errors") return Boolean(item.error) || item.state === "failed";
      return true;
    });
    return json({ items: items.slice(0, 200), nextCursor: items.length > 200 ? items[199]!.id : null });
  }),

  http.get("/admin/api/bench/runs/:id/export", async ({ params, request }) => {
    const id = idFromParam(params.id);
    const run = getMockRun(id);
    if (!run) return json({ error: "not_found", message: "Benchmark not found." }, 404);
    const items = getMockItems(id);
    if (new URL(request.url).searchParams.get("format") !== "csv") {
      return json({ run, summary: run.summary, manifest: run.manifest, items });
    }
    const rows = items.map((item) =>
      [item.taskId, item.candidateKey, item.repeatIdx, item.state, item.score ?? "", item.costPico].join(","),
    );
    return new HttpResponse(["taskId,candidate,repeat,state,score,costPico", ...rows].join("\n"), {
      headers: { "Content-Type": "text/csv; charset=utf-8" },
    });
  }),

  http.get("/admin/api/bench/runs/:id/cascade", async ({ params }) => {
    const id = idFromParam(params.id);
    if (!getMockRun(id)) return json({ error: "not_found", message: "Benchmark not found." }, 404);
    const items = getMockItems(id);
    const pair = pickCascadePair(items);
    if (!pair) return json({ error: "invalid_request", message: "A cascade replay needs at least two models in the run." }, 400);
    // Demo tasks have no scorer detail, so the answer-free check only asks for a complete, non-empty reply.
    const tasks = [...new Set(items.map((item) => item.taskId))].map((taskId) => ({ id: taskId, scorer: { kind: "none" } }));
    const report = replayCascade({ items: items as never, tasks: tasks as never, ...pair });
    if (!report) return json({ error: "invalid_request", message: "These candidates have no finished tasks in common." }, 400);
    return json(cascadeReportSchema.parse(report));
  }),

  http.get("/admin/api/bench/runs/:id/winner", ({ params, request }) => {
    const id = idFromParam(params.id);
    const run = getMockRun(id);
    if (!run) return json({ error: "not_found", message: "Benchmark not found." }, 404);
    return json(mockWinner(run, new URL(request.url).searchParams.get("candidate") ?? ""));
  }),

  http.post("/admin/api/playground/grade", async ({ request }) => {
    const input = bestOfGradeInputSchema.parse(await request.json());
    await delay(400);
    // The demo grader prefers the longest answer: a stand-in, not a real judgment.
    const best = [...input.answers].sort((a, b) => b.content.length - a.content.length)[0]!;
    return json(bestOfGradeResultSchema.parse({
      winnerId: best.id,
      rationale: "It answers the request most completely.",
      graderModel: "demo/grader",
      costUsd: 0.00004,
      budgetUsd: 0.02,
    }));
  }),
  http.post("/admin/api/routing/simulate", () =>
    json(simulationResultSchema.parse({
      days: 7,
      requests: 184,
      simulated: 184,
      actual: { id: "actual", label: "What happened", costUsd: 0.412, routable: 184, unroutable: 0, latencyMs: 1840, latencyCoverage: 1, topModels: [{ modelId: "anthropic/claude-sonnet-4.5", share: 0.62 }] },
      presets: [
        { id: "cheapest", label: "Cheapest", costUsd: 0.031, routable: 181, unroutable: 3, latencyMs: 2210, latencyCoverage: 1, topModels: [{ modelId: "google/gemini-2.5-flash-lite", share: 0.71 }] },
        { id: "fastest", label: "Fastest", costUsd: 0.088, routable: 181, unroutable: 3, latencyMs: 620, latencyCoverage: 1, topModels: [{ modelId: "groq/llama-3.1-8b-instant", share: 0.58 }] },
        { id: "smart", label: "Smart static", costUsd: 0.274, routable: 184, unroutable: 0, latencyMs: 1530, latencyCoverage: 1, topModels: [{ modelId: "openai/gpt-5-mini", share: 0.44 }] },
        { id: "large", label: "Large models", costUsd: 0.905, routable: 184, unroutable: 0, latencyMs: 2960, latencyCoverage: 1, topModels: [{ modelId: "anthropic/claude-opus-4.1", share: 0.81 }] },
      ],
      notes: [
        "Estimates use each request's recorded token counts and today's catalog prices. No model was called.",
        "Prompt text is not stored, so presets that read the prompt's wording (Smart static) are approximate.",
      ],
    })),
  ),
  http.get("/admin/api/routing/winner-rules", () => json({ rules: demoWinnerRules })),

  http.get("/admin/api/bench/drift", () => json({
    available: true,
    enabled: true,
    dailyBudgetUsd: 0.1,
    reservedTodayUsd: 0,
    includePaid: false,
    note: "Re-runs share a daily budget of $0.10 and use free models only.",
    schedules: demoDriftSchedules,
  })),

  http.post("/admin/api/bench/drift", async ({ request }) => {
    const body = (await request.json()) as { sourceRunId: string; everyHours: number; budgetUsd: number };
    if (body.budgetUsd > 0.1) return json({ error: "invalid_request", message: "Each re-run's limit must fit in the daily budget of $0.10." }, 400);
    const id = `drift_${demoDriftSchedules.length + 1}`;
    const nextAt = Date.now() + body.everyHours * 60 * 60 * 1000;
    demoDriftSchedules.push({ id, sourceRunId: body.sourceRunId, everyHours: body.everyHours, budgetUsd: body.budgetUsd, nextAt, runIds: [], latest: null });
    return json({ id, nextAt }, 201);
  }),

  http.delete("/admin/api/bench/drift/:id", ({ params }) => {
    const at = demoDriftSchedules.findIndex((entry) => entry.id === params.id);
    if (at < 0) return json({ error: "not_found", message: "No schedule with that id." }, 404);
    demoDriftSchedules.splice(at, 1);
    return json({ ok: true });
  }),

  http.post("/admin/api/routing/winner-rules", async ({ request }) => {
    const body = (await request.json()) as { runId: string; candidateKey: string; taskType: WinnerRule["taskType"] };
    const run = getMockRun(body.runId);
    if (!run) return json({ error: "not_found", message: "Benchmark not found." }, 404);
    const result = mockWinner(run, body.candidateKey);
    if (!result.eligible) return json({ error: "invalid_request", message: result.reason }, 400);
    const modelId = body.candidateKey.replace(/^model:/, "");
    const rule: WinnerRule = {
      id: `rule_${demoWinnerRules.length + 1}`, createdAt: Date.now(), runId: run.id, taskType: body.taskType, modelId,
      evidence: `Clearly better than ${result.comparisons.map((entry) => entry.other).join(", ")} in benchmark ${run.id}.`,
    };
    demoWinnerRules.unshift(rule);
    return json({ rule, summary: `Requests the router classifies as ${body.taskType} now go to ${modelId} first.` }, 201);
  }),

  http.delete("/admin/api/routing/winner-rules/:id", ({ params }) => {
    const at = demoWinnerRules.findIndex((rule) => rule.id === params.id);
    if (at < 0) return json({ error: "not_found", message: "No routing rule with that id." }, 404);
    demoWinnerRules.splice(at, 1);
    return json({ ok: true });
  }),

  http.post("/admin/api/bench/runs/:id/compare", async ({ params, request }) => {
    const body = (await request.json()) as { a: string; b: string };
    const comparison = compareMockRun(idFromParam(params.id), body.a, body.b);
    if (!comparison) return json({ error: "invalid", message: "These models have no tasks in common." }, 400);
    return json(comparison);
  }),

  http.post("/admin/api/bench/runs/:id/report", async ({ params, request }) => {
    const body = (await request.json()) as { router: string; baseline: string };
    const report = reportMockRun(idFromParam(params.id), body.router, body.baseline);
    if (!report) return json({ error: "invalid", message: "The router and baseline have no paired tasks." }, 400);
    return json(report);
  }),

  /* ---------------------------------------------------------------- */
  /* OpenAI-compatible chat with a streamed mock reply                 */
  /* ---------------------------------------------------------------- */
  http.post("/api/v1/chat/completions", async ({ request }) => {
    const body = (await request.json()) as {
      model?: string;
      messages?: Array<{ role: string; content: string }>;
    };
    const state = getState();
    const prompt = body.messages?.filter((m) => m.role === "user").at(-1)?.content ?? "Say hello";
    const requested = body.model ?? "auto";

    let trace: RoutingTrace;
    let modelId: string;
    if (requested.startsWith("router/") || ["auto", "cheapest", "fastest"].includes(requested)) {
      const preset = requested === "cheapest" ? "cheapest" : requested === "fastest" ? "fastest" : state.policy.preset;
      trace = buildTrace({ ...state.policy, preset }, { prompt });
      modelId = trace.selected.modelId;
    } else if (requested === "router/small" || requested === "router/large") {
      trace = buildTrace(
        {
          ...state.policy,
          preset: "custom",
          fallbacks: [
            {
              id: "one",
              label: requested,
              target: { kind: "tier", tier: requested === "router/small" ? "small" : "large" },
            },
          ],
        },
        { prompt },
      );
      modelId = trace.selected.modelId;
    } else {
      const model = MODELS.find((m) => m.id === requested || m.slug === requested) ?? MODELS[0]!;
      const endpoint = endpointsForModel(model.id)[0]!;
      trace = {
        id: `trace-${Date.now()}`,
        createdAt: Date.now(),
        selected: {
          modelId: model.id,
          modelName: model.slug,
          tier: model.tier,
          providerId: endpoint.providerId,
          providerName: endpoint.providerName,
          estimatedCostUsd: 0.0004,
          latencyMs: endpoint.latencyMs,
          reason: "Chosen from the model picker",
        },
        fallbacks: [],
        filtered: [],
        signals: ["Pinned model"],
        rulesApplied: [],
      };
      modelId = model.id;
    }

    const id = `req_mock_${Date.now()}`;
    const reply = mockReply(prompt);
    const tokens = Math.round(prompt.split(/\s+/).length * 1.4) + reply.split(/\s+/).length;

    const record: RequestLog = {
      id,
      at: Date.now(),
      requestedModel: requested,
      servedModel: modelId,
      providerId: trace.selected.providerId,
      providerName: trace.selected.providerName,
      latencyMs: trace.selected.latencyMs,
      promptTokens: Math.round(tokens * 0.4),
      completionTokens: Math.round(tokens * 0.6),
      costUsd: trace.selected.estimatedCostUsd ?? 0,
      status: "ok",
      retried: false,
      attempts: [
        {
          providerId: trace.selected.providerId,
          providerName: trace.selected.providerName,
          modelId,
          outcome: "success",
          at: Date.now(),
          latencyMs: trace.selected.latencyMs,
          reason: null,
        },
      ],
      trace,
      prompt,
      response: reply,
    };
    liveRequests.set(id, record);

    const encoder = new TextEncoder();
    const words = reply.split(/(?<=\s)/);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let index = 0;
        const tick = () => {
          if (index >= words.length) {
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
            return;
          }
          const chunk = { choices: [{ delta: { content: words[index++] } }] };
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
          setTimeout(tick, 24);
        };
        setTimeout(tick, 220);
      },
    });

    return new HttpResponse(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "x-generation-id": id,
        "x-router-model": trace.selected.modelId,
      },
    });
  }),
];
