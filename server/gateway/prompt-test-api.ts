import { Hono } from "hono";
import {
  WORKER_PROMPT_TEST_LIMITS, promptCarryOverInputSchema, promptSuggestInputSchema, promptTestCalls, promptTestInputSchema,
  promptVersionsInputSchema, type PromptHistory, type PromptTestLimits, type PromptVersion,
} from "../../src/lib/api/schemas";
import type { BenchExecutor } from "../bench/engine/engine";
import type { BenchStore } from "../bench/core/storage";
import { GatewayError } from "../core/errors";
import { picoFromUsd, usdFromPico } from "../core/money";
import { runCarryOver } from "../prompts/prompt-carry-over";
import { suggestPromptVersions } from "../prompts/prompt-suggest";
import { minimumBudgetPico, runPromptTest, type PromptTestEndpoint } from "../prompts/prompt-test";
import type { PromptEditorCatalog, PromptOptimizer, PromptRepairer } from "../router/prompt-optimize";
import type { RoutingDeps } from "./catalog-api";
import { bestOfGradeInputSchema } from "../../src/lib/api/schemas";
import { BEST_OF_BUDGET_USD, runBestOf } from "../prompts/best-of";
import { planRoute } from "../router/plan";

/**
 * A grader for best-of-N that is none of the compared models (AGENTS.md):
 * the first such model a large-model plan, then a smart plan, would use.
 */
export function chooseGrader(routing: RoutingDeps, prompt: string, exclude: ReadonlySet<string>, now: number): { modelId: string; providerId: string } | null {
  const catalog = routing.catalog;
  if (!catalog) return null;
  for (const model of ["router/large", "router/smart"]) {
    try {
      const plan = planRoute({ model, messages: [{ role: "user", content: prompt }] }, {
        catalog, policy: routing.policy, configuredProviders: routing.configuredProviders,
        ...(routing.localProvidersDown ? { localProvidersDown: routing.localProvidersDown } : {}),
        ...(routing.research ? { research: routing.research } : {}),
        seed: 1, now,
      });
      const pick = plan.attempts.find((attempt) => !exclude.has(attempt.modelId));
      if (pick) return { modelId: pick.modelId, providerId: pick.providerId };
    } catch {
      // No route for this preset; try the next one.
    }
  }
  return null;
}

export interface PromptTestApiDeps {
  routing: RoutingDeps;
  /** The gateway's bench executor: same plan, pin and spend reservation path as benchmarks. */
  executor?: BenchExecutor;
  /** The local prompt editor; absent on the Worker, where only fixed edits are offered. */
  optimize?: PromptOptimizer;
  /** The local editor that fixes a prompt from its failed answers; absent on the Worker. */
  repair?: PromptRepairer;
  /** Local editor models; absent on the Worker. */
  editors?: PromptEditorCatalog;
  /** Saved prompt versions; the bench store. */
  history?: Pick<BenchStore, "savePromptVersions" | "listPromptVersions" | "deletePromptVersion">;
  now?: () => number;
  /** Test size limits; the Worker's small limits when absent. */
  limits?: Omit<PromptTestLimits, "editors" | "defaultEditor">;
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
  const limits = deps.limits ?? WORKER_PROMPT_TEST_LIMITS;
  const listEditors = async (signal?: AbortSignal) => (deps.editors ? await deps.editors.list(signal).catch(() => []) : []);

  /** The default editor, or another installed one when it is missing. */
  const installedDefault = (editors: Awaited<ReturnType<typeof listEditors>>) =>
    editors.find((editor) => editor.model === deps.editors?.defaultModel)?.model ?? editors[0]?.model ?? null;

  app.get("/admin/api/prompts/limits", async (c) => {
    const editors = await listEditors(c.req.raw.signal);
    const body: PromptTestLimits = { ...limits, editors, defaultEditor: installedDefault(editors) };
    return c.json(body);
  });

  // Free: it calls only the local editor, never a paid model. The test scores the versions.
  app.post("/admin/api/prompts/suggest", async (c) => {
    const parsed = promptSuggestInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw GatewayError.badRequest(issue?.message ?? "Invalid request.", issue?.path.join("."));
    }
    const input = parsed.data;
    if (input.slots > limits.maxVariants - 1) {
      throw GatewayError.badRequest(`This gateway tests at most ${limits.maxVariants} versions.`, "slots");
    }
    const editors = await listEditors(c.req.raw.signal);
    const model = input.editorModel ?? installedDefault(editors) ?? deps.editors?.defaultModel;
    if (input.editorModel && !editors.some((editor) => editor.model === input.editorModel)) {
      throw GatewayError.badRequest(`${input.editorModel} is not a local Ollama model on this gateway.`, "editorModel");
    }
    const digest = editors.find((editor) => editor.model === model)?.digest ?? null;
    return c.json(await suggestPromptVersions(input, {
      optimize: deps.optimize, repair: deps.repair, ...(model ? { model, digest } : {}),
    }, c.req.raw.signal));
  });

  app.post("/admin/api/prompts/test", async (c) => {
    const parsed = promptTestInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw GatewayError.badRequest(issue?.message ?? "Invalid prompt test.", issue?.path.join("."));
    }
    if (!deps.executor) throw new GatewayError("not_configured", "Prompt tests need the gateway executor.", 503);
    const input = parsed.data;
    if (input.variants.length > limits.maxVariants) throw GatewayError.badRequest(`This gateway tests at most ${limits.maxVariants} versions.`, "variants");
    if (input.examples.length > limits.maxExamples) throw GatewayError.badRequest(`This gateway takes at most ${limits.maxExamples} examples.`, "examples");
    if (promptTestCalls(input) > limits.maxCalls) {
      throw GatewayError.badRequest(
        `This test needs ${promptTestCalls(input)} calls; this gateway allows ${limits.maxCalls}. Use fewer versions or examples${limits.maxCalls < 200 ? ", or run it on the local gateway" : ""}.`,
        "examples");
    }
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

  const history = () => {
    if (!deps.history) throw new GatewayError("not_configured", "Prompt history needs the bench store.", 503);
    return deps.history;
  };
  app.get("/admin/api/prompts/history", async (c) => {
    const body: PromptHistory = { versions: await history().listPromptVersions(2_000) };
    return c.json(body);
  });
  // Saved only on the user's request, like a task set: these are prompts the user chose to keep, not logs.
  app.post("/admin/api/prompts/history", async (c) => {
    const parsed = promptVersionsInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw GatewayError.badRequest(issue?.message ?? "Invalid request.", issue?.path.join("."));
    }
    const createdAt = (deps.now ?? Date.now)();
    const versions: PromptVersion[] = parsed.data.versions.map((version, index) => ({
      ...version, id: crypto.randomUUID(), createdAt: createdAt + index, family: parsed.data.family,
    }));
    await history().savePromptVersions(versions);
    return c.json({ versions }, 201);
  });
  app.delete("/admin/api/prompts/history/:id", async (c) => {
    if (!(await history().deletePromptVersion(c.req.param("id")))) throw GatewayError.notFound("No saved version with that id.");
    return c.json({ ok: true });
  });

  app.post("/admin/api/prompts/carry-over", async (c) => {
    const parsed = promptCarryOverInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw GatewayError.badRequest(issue?.message ?? "Invalid request.", issue?.path.join("."));
    }
    if (!deps.executor) throw new GatewayError("not_configured", "Prompt tests need the gateway executor.", 503);
    const input = { ...parsed.data, maxTokens: parsed.data.maxTokens ?? 256 };
    if (input.check === "judge" && !input.judge) throw GatewayError.badRequest("Choose a model to grade the answers.", "judge.model");
    const calls = input.models.length * promptTestCalls({ variants: [input.original, input.version], examples: input.examples, seen: [[], input.seen ?? []] });
    if (calls > limits.maxCalls) {
      throw GatewayError.badRequest(`This check needs ${calls} calls; this gateway allows ${limits.maxCalls}. Choose fewer models or examples.`, "models");
    }
    const judge = input.check === "judge" && input.judge ? resolveEndpoint(deps.routing, input.judge.model, undefined, "judge.model") : undefined;
    return c.json(await runCarryOver(input, {
      executor: deps.executor,
      ...(judge ? { judgeEndpoint: judge } : {}),
      endpointFor: (modelId) => {
        try {
          return resolveEndpoint(deps.routing, modelId, undefined);
        } catch (error) {
          return `Not run: ${(error as Error).message}`;
        }
      },
    }));
  });

  /** Best of 2–4 Playground answers by an AI grader (decision 0042). */
  app.post("/admin/api/playground/grade", async (c) => {
    const parsed = bestOfGradeInputSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw GatewayError.badRequest(issue?.message ?? "Invalid request.", issue?.path.join("."));
    }
    if (!deps.executor) throw new GatewayError("not_configured", "Grading needs the gateway executor.", 503);
    const input = parsed.data;
    const exclude = new Set(input.answers.map((answer) => answer.modelId));
    const grader = chooseGrader(deps.routing, input.prompt, exclude, (deps.now ?? Date.now)());
    if (!grader) {
      throw new GatewayError("not_configured", "No AI grader is available that isn't one of the compared models. Add a provider key for another model.", 409);
    }
    try {
      const result = await runBestOf({ prompt: input.prompt, answers: input.answers, grader }, deps.executor);
      return c.json({ ...result, costUsd: usdFromPico(result.costPico), budgetUsd: BEST_OF_BUDGET_USD });
    } catch (error) {
      throw new GatewayError("upstream_error", (error as Error).message, 502);
    }
  });

  return app;
}
