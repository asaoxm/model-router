import { Hono, type Context } from "hono";
import { keepsContent, lastUserText, replyText } from "./request-content";
import { z } from "zod";
import { GatewayError, errorResponseBody } from "../core/errors";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Clock } from "../core/clock";
import { newId } from "../core/clock";
import { hashString } from "../core/rng";
import { costPico, usdFromPico } from "../core/money";
import type { CatalogIndex } from "../catalog/index";
import type { AdminStore } from "./admin-store";
import { providerPreferencesSchema } from "../router/pipeline";
import type { RoutingDeps } from "./catalog-api";
import { toConsoleTrace } from "./catalog-api";
import { planRoute, type RoutingPlan } from "../router/plan";
import { parseRequest, type RouteRequest } from "../router/stages";
import { CASCADE_MODEL, CASCADE_STRONG, CASCADE_CHEAP, cascadeStart, checkAnswer } from "../router/cascade";
import { executePlan, type AttemptEvent, type FetchLike } from "../router/executor";
import type { EndpointStat } from "../router/stats";
import type { TaskType } from "../router/classify";
import { isAgentTools } from "../router/agent-work";
import { assessRequest, inspectMessageContent } from "../router/assess";
import { parseGeminiMedia } from "../adapters/gemini-media";
import type { AccessKey, RequestLog } from "../../src/lib/api/schemas";
import { applyKeyRules } from "./key-rules";
import { TokenBucketRateLimiter, checkMonthlyCap, rateLimitError, spendCapError } from "./limits";

const TASKS: readonly TaskType[] = ["code", "math", "reasoning", "knowledge", "summarization", "general"];

const chatBodySchema = z
  .object({
    model: z.string().min(1),
    messages: z.array(z.object({ role: z.string(), content: z.unknown() })).min(1),
    stream: z.boolean().optional(),
    max_tokens: z.number().int().min(1).max(1_000_000).optional(),
    max_completion_tokens: z.number().int().min(1).max(1_000_000).optional(),
    models: z.array(z.string().min(1)).optional(),
    provider: providerPreferencesSchema.optional(),
    route: z.literal("fallback").optional(),
    tools: z.array(z.unknown()).optional(),
    response_format: z.record(z.string(), z.unknown()).optional(),
    usage: z.record(z.string(), z.unknown()).optional(),
    service_tier: z.unknown().optional(),
    speed: z.unknown().optional(),
  })
  .passthrough()
  .superRefine((body, ctx) => {
    for (const field of ["service_tier", "speed"] as const) {
      if (body[field] !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: `${field} is not implemented; accepting it would route or bill a different service tier.`,
        });
      }
    }
  });

export interface ChatDeps {
  routing: RoutingDeps;
  clock: Clock;
  admin: AdminStore;
  keyFor(providerId: string): string | null;
  fetchImpl?: FetchLike;
  attemptTimeoutMs?: number;
  totalDeadlineMs?: number;
  /** LOG_PROMPTS; with the console's "store prompts" setting, the log keeps content. */
  logPrompts?: boolean;
  /**
   * Who is calling: an access key, null for an admin or open local mode, or a
   * thrown 401 (decision 0041). Without it the route is open, as in tests.
   */
  authorize?(c: Context): Promise<AccessKey | null>;
}

/** POST /api/v1/chat/completions and the /v1 alias. */
export function createChatApi(deps: ChatDeps): Hono {
  const app = new Hono();
  // One bucket per key and limit; best effort on Workers, where isolates are short-lived.
  const keyLimiters = new Map<string, TokenBucketRateLimiter>();

  /** Rate limit, monthly cap and touch for an access key. */
  const admitKey = async (key: AccessKey) => {
    if (key.rateLimitPerMin) {
      const id = `${key.id}:${key.rateLimitPerMin}`;
      const limiter = keyLimiters.get(id) ?? new TokenBucketRateLimiter(key.rateLimitPerMin, () => deps.clock.now());
      keyLimiters.set(id, limiter);
      const decision = await limiter.consume(key.id);
      if (!decision.allowed) throw rateLimitError(decision);
    }
    if (key.monthlyCapUsd) {
      const now = deps.clock.now();
      const date = new Date(now);
      const spent = await deps.admin.keySpendSince(key.id, Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
      const check = checkMonthlyCap(spent, key.monthlyCapUsd, now);
      if (!check.allowed) throw spendCapError(check);
    }
    await deps.admin.touchKey(key).catch(() => {});
  };

  const handler = async (c: Context) => {
    const catalog = deps.routing.catalog;
    if (!catalog) {
      throw new GatewayError("not_configured", "The catalog is not loaded yet. Run `npm run catalog:sync`.", 503);
    }

    const key = deps.authorize ? await deps.authorize(c) : null;
    if (key) await admitKey(key);

    const raw = await c.req.json().catch(() => null);
    const parsed = chatBodySchema.safeParse(raw ?? {});
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw GatewayError.badRequest(issue?.message ?? "Invalid request body.", issue?.path.join("."));
    }
    const body = parsed.data;
    const stream = body.stream === true;
    const parts = body.messages.map((message) => ({ role: message.role, ...inspectMessageContent(message.content) }));
    const messages = parts.map((message) => ({ role: message.role, content: message.text }));
    const inputModalities = [...new Set(parts.flatMap((message) => message.modalities))];
    const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
    const hasJsonSchema = body.response_format?.type === "json_schema" || body.response_format?.type === "json_object";
    const hasImages = inputModalities.includes("image");
    const requestedParameters = ["temperature", "top_p", "logprobs", "top_logprobs", "parallel_tool_calls", "tool_choice"]
      .filter((parameter) => Object.hasOwn(body, parameter));
    const maxTokens = body.max_completion_tokens ?? body.max_tokens;
    const taskOverride = taskFromHeader(c.req.header("x-router-task"));
    const inlineGeminiMedia = inputModalities.some((modal) => modal === "video" || modal === "pdf")
      && Boolean(parseGeminiMedia(body.messages));

    const ruled = applyKeyRules(
      { model: body.model, ...(body.provider ? { provider: body.provider } : {}) },
      key,
      catalog.listProviders().filter((provider) => provider.kind === "local").map((provider) => provider.id),
    );
    const request: RouteRequest = {
      model: ruled.model,
      ...(body.models ? { models: body.models } : {}),
      ...(ruled.provider ? { provider: ruled.provider } : {}),
      ...(maxTokens ? { max_tokens: maxTokens } : {}),
      messages,
      ...(body.route ? { route: body.route } : {}),
      hasTools,
      ...(body.tools ? { agentWork: isAgentTools(body.tools) } : {}),
      hasJsonSchema,
      hasImages,
      inputModalities,
      ...(inlineGeminiMedia ? { inlineGeminiMedia } : {}),
      requestedParameters,
      ...(taskOverride ? { taskOverride } : {}),
    };

    const stats = deps.routing.stats ? await statsForCatalog(catalog, deps.routing.stats) : undefined;
    const planFor = (model: string): RoutingPlan => planRoute({ ...request, model }, {
      catalog,
      policy: deps.routing.policy,
      configuredProviders: deps.routing.configuredProviders,
      ...(deps.routing.localProvidersDown ? { localProvidersDown: deps.routing.localProvidersDown } : {}),
      ...(deps.routing.research ? { research: deps.routing.research } : {}),
      ...(deps.routing.preferences ? { preferences: deps.routing.preferences } : {}),
      ...(deps.routing.ranker ? { ranker: deps.routing.ranker } : {}),
      ...(deps.routing.value ? { value: deps.routing.value } : {}),
      ...(stats ? { stats } : {}),
      seed: Number.parseInt(hashString(JSON.stringify(body)), 16) || 1,
      now: deps.clock.now(),
    });

    // router/cascade (decision 0039): pick the first tier from the request's complexity.
    const cascade = ruled.model === CASCADE_MODEL ? (() => {
      const routed = parseRequest({ ...request, model: CASCADE_CHEAP }, deps.routing.policy);
      const assessment = assessRequest(messages, routed.features, {
        modalities: inputModalities,
        ...(maxTokens !== undefined ? { maxTokens } : {}),
        ...(taskOverride ? { override: taskOverride } : {}),
      });
      return { start: cascadeStart({ complexity: assessment.complexity, hasImages, stream }), wantsJson: assessment.structuredOutput };
    })() : null;
    const plan = (() => {
      try {
        return planFor(cascade?.start.model ?? ruled.model);
      } catch (error) {
        throw explainKeyRule(error, key);
      }
    })();

    const upstreamBody: Record<string, unknown> = { ...body };
    delete upstreamBody.models;
    delete upstreamBody.provider;
    delete upstreamBody.route;
    delete upstreamBody.usage;
    if (stream) upstreamBody.stream = true;
    else delete upstreamBody.stream;

    const features: NonNullable<RequestLog["features"]> = {
      taskType: plan.trace.features.taskType,
      promptTokensEst: plan.trace.features.promptTokensEst,
      hasImages: plan.trace.features.hasImages,
      hasTools: plan.trace.features.hasTools,
      hasJsonSchema: plan.trace.features.hasJsonSchema,
      maxTokens: maxTokens ?? null,
    };
    const toLogAttempts = (attempts: readonly AttemptEvent[]) => attempts.map((attempt) => ({
      providerId: attempt.providerId,
      providerName: catalog.getProvider(attempt.providerId)?.name ?? attempt.providerId,
      modelId: attempt.modelId,
      outcome: attempt.outcome,
      at: attempt.at,
      latencyMs: attempt.latencyMs,
      reason: attempt.reason,
    }));

    const execute = async (target: RoutingPlan) => {
      try {
        return await executePlan(
          { plan: target, body: upstreamBody, stream, headers: inboundHeaders(c.req.raw.headers) },
          {
            fetch: deps.fetchImpl ?? fetch,
            clock: deps.clock,
            catalog,
            keyFor: deps.keyFor,
            ...(deps.routing.stats ? { stats: deps.routing.stats } : {}),
            ...(deps.attemptTimeoutMs ? { attemptTimeoutMs: deps.attemptTimeoutMs } : {}),
            ...(deps.totalDeadlineMs ? { totalDeadlineMs: deps.totalDeadlineMs } : {}),
          },
        );
      } catch (error) {
        // Every upstream failed: keep a failed entry, so provider health sees it.
        const attempts = (error as { attempts?: AttemptEvent[] }).attempts;
        const failed = attempts?.filter((attempt) => attempt.outcome !== "skipped") ?? [];
        const last = failed.at(-1);
        if (last) {
          await deps.admin.recordRequest({
            id: newId("req"), at: deps.clock.now(), requestedModel: body.model, servedModel: last.modelId,
            providerId: last.providerId, providerName: catalog.getProvider(last.providerId)?.name ?? last.providerId,
            latencyMs: failed.reduce((sum, attempt) => sum + attempt.latencyMs, 0), promptTokens: 0, completionTokens: 0, costUsd: 0,
            status: "error", retried: failed.length > 1, attempts: toLogAttempts(attempts ?? []),
            trace: toConsoleTrace(target, catalog), prompt: null, response: null, features, keyId: key?.id ?? null,
          }).catch(() => {});
        }
        throw error;
      }
    };

    let outcome = await execute(plan);
    let servedPlan = plan;
    let earlierCostPico = 0;
    let earlierUsage = { promptTokens: 0, completionTokens: 0 };
    let earlierAttempts: AttemptEvent[] = [];
    const cascadeNotes: string[] = cascade ? [cascade.start.note] : [];
    let cascadeHeader: string | null = cascade
      ? cascade.start.model === CASCADE_STRONG ? "skipped" : cascade.start.check ? "passed" : "unchecked"
      : null;
    if (cascade?.start.check && outcome.kind === "json") {
      const verdict = checkAnswer(outcome.body, { wantsJson: cascade.wantsJson });
      if (verdict.ok) {
        cascadeNotes.push("The answer passed the quality check.");
      } else {
        const strongPlan = planFor(CASCADE_STRONG);
        try {
          const strong = await execute(strongPlan);
          earlierCostPico = costPico(outcome.usage, outcome.served.pricing);
          earlierUsage = { promptTokens: outcome.usage.promptTokens, completionTokens: outcome.usage.completionTokens };
          earlierAttempts = outcome.attempts;
          outcome = strong;
          servedPlan = strongPlan;
          cascadeHeader = `escalated; reason=${verdict.reason}`;
          cascadeNotes.push(`${verdict.message} Asked a large model once.`);
        } catch {
          cascadeHeader = `escalation_failed; reason=${verdict.reason}`;
          cascadeNotes.push(`${verdict.message} The large model failed, so the small model's answer is returned.`);
        }
      }
    }

    const baseTrace = toConsoleTrace(servedPlan, catalog);
    const trace = cascadeNotes.length ? { ...baseTrace, signals: [...baseTrace.signals, ...cascadeNotes] } : baseTrace;
    const served = outcome.served;
    const provider = catalog.getProvider(served.providerId);
    // An escalated cascade pays for both answers.
    const costUsd = usdFromPico(costPico(outcome.usage, served.pricing) + earlierCostPico);
    const allAttempts = [...earlierAttempts, ...outcome.attempts];
    const latencyMs = allAttempts.reduce((sum, attempt) => sum + attempt.latencyMs, 0);
    const keep = deps.logPrompts ? keepsContent(true, await deps.admin.getSettings()) : false;
    const log: RequestLog = {
      id: newId("req"),
      at: deps.clock.now(),
      requestedModel: body.model,
      servedModel: served.modelId,
      providerId: served.providerId,
      providerName: provider?.name ?? served.providerId,
      latencyMs,
      promptTokens: outcome.usage.promptTokens + earlierUsage.promptTokens,
      completionTokens: outcome.usage.completionTokens + earlierUsage.completionTokens,
      costUsd,
      status: "ok",
      retried: allAttempts.filter((attempt) => attempt.outcome === "error").length > 0 || earlierAttempts.length > 0,
      attempts: toLogAttempts(allAttempts),
      trace,
      prompt: keep ? lastUserText(body.messages) : null,
      response: keep && outcome.kind !== "stream" ? replyText(outcome.body) : null,
      features,
      keyId: key?.id ?? null,
    };
    // Awaited: on Workers an unawaited D1 write can be cut off once the response is sent.
    await deps.admin.recordRequest(log).catch(() => {});

    if (outcome.kind === "stream") {
      return new Response(outcome.stream, {
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no",
          "x-modelrouter-provider": served.providerId,
          "x-router-model": served.modelId,
          // OpenRouter returns this on every endpoint; `/generation?id=` resolves it.
          "x-generation-id": log.id,
          ...(cascadeHeader ? { "x-router-cascade": cascadeHeader } : {}),
        },
      });
    }

    return c.json(
      { ...outcome.body, provider: served.providerId },
      200,
      {
        "x-modelrouter-provider": served.providerId,
        "x-router-model": served.modelId,
        "x-generation-id": log.id,
        ...(cascadeHeader ? { "x-router-cascade": cascadeHeader } : {}),
      },
    );
  };

  app.post("/api/v1/chat/completions", handler);
  app.post("/v1/chat/completions", handler);
  app.onError((error, c) => {
    const { status, body } = errorResponseBody(error);
    return c.json(body, status as ContentfulStatusCode);
  });
  return app;
}

async function statsForCatalog(
  catalog: CatalogIndex,
  store: NonNullable<RoutingDeps["stats"]>,
): Promise<ReadonlyMap<string, EndpointStat>> {
  const ids = catalog.listModels().flatMap((model) => catalog.getEndpoints(model.id).map((endpoint) => endpoint.id));
  return store.list(ids);
}

/** When a key's data rule left nothing to route to, say so instead of a bare "no routable endpoint". */
function explainKeyRule(error: unknown, key: AccessKey | null): unknown {
  if (!(error instanceof GatewayError) || !key || error.status !== 404) return error;
  const rule = key.privacy === "zdr" ? "zero-retention providers" : key.privacy === "local" ? "local models" : null;
  if (!rule) return error;
  return new GatewayError(error.code, `${error.message} This access key may use ${rule} only, and none of them can serve this request.`, error.status, error.param);
}

function inboundHeaders(headers: Headers): Record<string, string> {
  const output: Record<string, string> = {};
  for (const name of ["http-referer", "x-title"]) {
    const value = headers.get(name);
    if (value) output[name] = value;
  }
  return output;
}

function taskFromHeader(value: string | undefined): TaskType | null {
  return value && (TASKS as readonly string[]).includes(value) ? (value as TaskType) : null;
}
