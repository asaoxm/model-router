import { Hono } from "hono";
import { z } from "zod";
import type { Clock } from "../core/clock";
import { GatewayError } from "../core/errors";
import { usdFromPico } from "../core/money";
import type { TaskType } from "../router/classify";
import { planRoute } from "../router/plan";
import type { RouteRequest } from "../router/stages";
import { simulateRouting, type SimFeatures, type SimRow } from "../router/simulate";
import type { RoutingDeps } from "./catalog-api";
import type { RequestLogStore } from "./request-log";

const TASKS: readonly string[] = ["code", "math", "reasoning", "knowledge", "summarization", "general"];
/** At most this many recent requests are read. */
const SAMPLE_LIMIT = 2_000;

const body = z.object({ days: z.number().int().min(1).max(90).default(7) });

/**
 * A stand-in request with the same routing features. No prompt text is
 * stored, so the message is filler of about the recorded token count.
 */
export function requestFromFeatures(model: string, features: SimFeatures): RouteRequest {
  const filler = "data ".repeat(Math.max(1, Math.min(features.promptTokensEst, 200_000)));
  return {
    model,
    messages: [{ role: "user", content: filler }],
    hasTools: features.hasTools,
    hasJsonSchema: features.hasJsonSchema,
    hasImages: features.hasImages,
    inputModalities: features.hasImages ? ["text", "image"] : ["text"],
    ...(features.maxTokens ? { max_tokens: features.maxTokens } : {}),
    ...(TASKS.includes(features.taskType) ? { taskOverride: features.taskType as TaskType } : {}),
  };
}

const toUsdRow = (row: SimRow) => ({ ...row, costUsd: usdFromPico(row.costPico) });

/** POST /admin/api/routing/simulate: replays past requests under each preset (decision 0040). */
export function createSimulateApi(deps: { routing: RoutingDeps; requestLog: Pick<RequestLogStore, "listRequestSamples">; clock: Clock }): Hono {
  const app = new Hono();
  app.post("/admin/api/routing/simulate", async (c) => {
    const catalog = deps.routing.catalog;
    if (!catalog) throw new GatewayError("not_configured", "The routing catalog is not loaded.", 503);
    const parsed = body.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) throw GatewayError.badRequest(parsed.error.issues[0]?.message ?? "Invalid request.", "days");
    const now = deps.clock.now();
    const samples = await deps.requestLog.listRequestSamples(now - parsed.data.days * 86_400_000, SAMPLE_LIMIT);
    const stats = deps.routing.stats ? await deps.routing.stats.list([...new Set(catalog.listModels().flatMap((model) => catalog.getEndpoints(model.id).map((endpoint) => endpoint.id)))]) : undefined;

    const result = simulateRouting({
      samples,
      plan: (model, features) => {
        try {
          return planRoute(requestFromFeatures(model, features), {
            catalog,
            policy: deps.routing.policy,
            configuredProviders: deps.routing.configuredProviders,
            ...(deps.routing.localProvidersDown ? { localProvidersDown: deps.routing.localProvidersDown } : {}),
            ...(deps.routing.research ? { research: deps.routing.research } : {}),
            ...(deps.routing.preferences ? { preferences: deps.routing.preferences } : {}),
            ...(deps.routing.ranker ? { ranker: deps.routing.ranker } : {}),
            ...(deps.routing.value ? { value: deps.routing.value } : {}),
            ...(stats ? { stats } : {}),
            seed: 1,
            now,
          }).attempts[0] ?? null;
        } catch {
          return null;
        }
      },
      latency: (endpointId, outputTokens) => {
        const stat = stats?.get(endpointId);
        if (!stat?.ttfbMsEwma) return null;
        const streaming = stat.tokensPerSecEwma ? (outputTokens / stat.tokensPerSecEwma) * 1000 : 0;
        return stat.ttfbMsEwma + streaming;
      },
    });
    return c.json({ days: parsed.data.days, ...result, actual: toUsdRow(result.actual), presets: result.presets.map(toUsdRow) });
  });
  return app;
}
