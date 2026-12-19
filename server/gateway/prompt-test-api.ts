import { Hono } from "hono";
import { promptSuggestInputSchema, promptTestInputSchema } from "../../src/lib/api/schemas";
import type { BenchExecutor } from "../bench/engine/engine";
import { GatewayError } from "../core/errors";
import { picoFromUsd, usdFromPico } from "../core/money";
import { suggestPromptVersions } from "../prompts/prompt-suggest";
import { minimumBudgetPico, runPromptTest, type PromptTestEndpoint } from "../prompts/prompt-test";
import type { PromptOptimizer, PromptRepairer } from "../router/prompt-optimize";
import type { RoutingDeps } from "./catalog-api";

export interface PromptTestApiDeps {
  routing: RoutingDeps;
  /** The gateway's bench executor: same plan, pin and spend reservation path as benchmarks. */
  executor?: BenchExecutor;
  /** The local prompt editor; absent on the Worker, where only fixed edits are offered. */
  optimize?: PromptOptimizer;
  /** The local editor that fixes a prompt from its failed answers; absent on the Worker. */
  repair?: PromptRepairer;
}

const usd = (value: number) => `$${value.toLocaleString("en-US", { maximumSignificantDigits: 3 })}`;

/** The cheapest ready provider option for the model, or the one the caller pinned. */
function resolveEndpoint(routing: RoutingDeps, modelId: string, providerId: string | undefined, field = "modelId"): PromptTestEndpoint {
  const catalog = routing.catalog;
  if (!catalog) throw new GatewayError("not_configured", "The routing catalog is not loaded.", 503);
  if (!catalog.getModel(modelId)) throw GatewayError.badRequest(`Model ${modelId} is not in the catalog. Pick a specific model.`, field);
  const ready = catalog.getEndpoints(modelId)
    .filter((endpoint) => endpoint.status === "active" && routing.configuredProviders.has(endpoint.providerId))
    .filter((endpoint) => !providerId || endpoint.providerId === providerId)
    .sort((a, b) => (a.pricing.promptPico + a.pricing.completionPico) - (b.pricing.promptPico + b.pricing.completionPico)
      || a.id.localeCompare(b.id));
  const chosen = ready[0];
  if (!chosen) throw GatewayError.badRequest(`No ready provider serves ${modelId}. Add a provider key or pick another model.`, field);
  return { providerId: chosen.providerId, pricing: chosen.pricing, contextLength: chosen.contextLength };
}

export function createPromptTestApi(deps: PromptTestApiDeps): Hono {
  const app = new Hono();

  // Free: it calls only the local editor, never a paid model. The test scores the versions.
  app.post("/admin/api/prompts/suggest", async (c) => {
    const parsed = promptSuggestInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw GatewayError.badRequest(issue?.message ?? "Invalid request.", issue?.path.join("."));
    }
    return c.json(await suggestPromptVersions(parsed.data, { optimize: deps.optimize, repair: deps.repair }, c.req.raw.signal));
  });

  app.post("/admin/api/prompts/test", async (c) => {
    const parsed = promptTestInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw GatewayError.badRequest(issue?.message ?? "Invalid prompt test.", issue?.path.join("."));
    }
    if (!deps.executor) throw new GatewayError("not_configured", "Prompt tests need the gateway executor.", 503);
    const input = parsed.data;
    const endpoint = resolveEndpoint(deps.routing, input.modelId, input.providerId);
    const judge = input.check === "judge" && input.judge
      ? resolveEndpoint(deps.routing, input.judge.model, undefined, "judge.model")
      : undefined;
    const minimum = minimumBudgetPico(input, endpoint, judge);
    if (picoFromUsd(input.budgetUsd) < minimum) {
      throw GatewayError.badRequest(
        `This test needs a spending limit of at least ${usd(usdFromPico(minimum))}: the estimate${judge ? ", including grading," : ""} plus one call's worst case, held while it runs.`,
        "budgetUsd",
      );
    }
    return c.json(await runPromptTest(input, endpoint, deps.executor, judge));
  });

  return app;
}
