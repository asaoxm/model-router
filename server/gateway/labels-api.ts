import { Hono } from "hono";
import { GatewayError } from "../core/errors";
import type { Clock } from "../core/clock";
import type { BenchStore } from "../bench/core/storage";
import {
  buildPreferenceIndex, labelInputSchema, MIN_PREFERENCE_COMPARISONS, PREFERENCE_WEIGHT, summarizeLabels,
  type PreferenceLabel,
} from "../labels/labels";
import { assessRequest } from "../router/assess";
import { parseRequest, type RouteRequest } from "../router/stages";
import { sha256Hex } from "./admin-store";
import type { RoutingDeps } from "./catalog-api";

export interface LabelsApiDeps {
  store: BenchStore;
  clock: Clock;
  routing: RoutingDeps;
  /** Keep prompt text with a label. Mirrors LOG_PROMPTS; off by default. */
  logPrompts: boolean;
}

/** Rebuild the routing preference snapshot from storage. */
export async function refreshPreferences(store: BenchStore, routing: RoutingDeps): Promise<void> {
  routing.preferences = buildPreferenceIndex(await store.listLabels());
}

/** The task class recommendations use, computed the same way as `/routing/recommend`. */
export function labelTask(prompt: string, routing: RoutingDeps): string {
  const messages = [{ role: "user", content: prompt }];
  const request: RouteRequest = { model: "router/smart", messages };
  return assessRequest(messages, parseRequest(request, routing.policy).features, { modalities: ["text"] }).task;
}

export function createLabelsApi(deps: LabelsApiDeps): Hono {
  const app = new Hono();

  app.post("/admin/api/labels", async (c) => {
    const parsed = labelInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw GatewayError.badRequest(issue?.message ?? "Invalid label.", issue?.path.join("."));
    }
    const input = parsed.data;
    const catalog = deps.routing.catalog;
    const unknown = catalog ? input.candidates.find((candidate) => !catalog.getModel(candidate.modelId)) : undefined;
    if (unknown) throw GatewayError.badRequest(`Model ${unknown.modelId} is not in the catalog.`, "candidates");

    const label: PreferenceLabel = {
      id: input.id,
      createdAt: deps.clock.now(),
      promptHash: await sha256Hex(input.prompt),
      task: labelTask(input.prompt, deps.routing),
      candidates: input.candidates.map((candidate) => ({ modelId: candidate.modelId, providerId: candidate.providerId ?? null })),
      winnerModelId: input.winnerModelId,
      prompt: deps.logPrompts ? input.prompt : null,
    };
    await deps.store.saveLabel(label);
    await refreshPreferences(deps.store, deps.routing);
    return c.json(label, 201);
  });

  app.delete("/admin/api/labels/:id", async (c) => {
    if (!(await deps.store.deleteLabel(c.req.param("id")))) throw GatewayError.notFound("Label not found.");
    await refreshPreferences(deps.store, deps.routing);
    return c.json({ ok: true });
  });

  app.get("/admin/api/labels", async (c) => {
    const limit = Math.min(500, Math.max(1, Number(c.req.query("limit") ?? 100) || 100));
    const items = await deps.store.listLabels(limit);
    return c.json({ items });
  });

  app.get("/admin/api/labels/summary", async (c) => {
    const labels = await deps.store.listLabels();
    return c.json({
      labels: labels.length,
      minComparisons: MIN_PREFERENCE_COMPARISONS,
      weight: PREFERENCE_WEIGHT,
      rows: summarizeLabels(buildPreferenceIndex(labels)),
    });
  });

  return app;
}
