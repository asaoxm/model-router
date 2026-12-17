import { pickCascadePair, replayCascade } from "../bench/stats/cascade";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { GatewayError } from "../core/errors";
import type { Clock } from "../core/clock";
import { buildSuite } from "../bench/core/factory";
import { runConfigSchema, scorerSpecSchema, taskCategorySchema, chatMessageSchema } from "../bench/core/schemas";
import type { BenchRun } from "../bench/core/schemas";
import type { BenchStore } from "../bench/core/storage";
import type { BenchEngine } from "../bench/engine/engine";
import { estimateRun } from "../bench/engine/estimate";
import { compareCandidates } from "../bench/compare";
import { HF_MAX_SAMPLE, HF_REGISTRY, registryEntry, sampleHuggingFace, type FetchLike } from "../bench/sources/huggingface";
import { parseUpload, UPLOAD_LIMITS } from "../bench/sources/parse";
import type { TokenPricing } from "../core/money";
import type { CatalogIndex } from "../catalog/index";
import { isRubricId } from "../bench/scorers/judge";

export interface BenchApiDeps {
  store: BenchStore;
  engine: BenchEngine;
  clock: Clock;
  hfToken?: string | null;
  fetchImpl?: FetchLike;
  /** Catalog price lookup, so the estimate is honest about what it knows. */
  pricing?: (modelId: string) => TokenPricing | null;
  /** Catalog and key state, used to refuse runs that cannot possibly work. */
  catalog?: CatalogIndex | null;
  configuredProviders?: ReadonlySet<string>;
  /**
   * Step computes the summary inline once the run is exhausted. This is the
   * local fallback; a queue/scheduler driver disables it and calls `/finalize`
   * (or sends a finalize message) instead.
   */
  inlineFinalize?: boolean;
  /**
   * Queue dispatch. When a Queues binding is present, `/start` and `/resume`
   * send the first message and `/step` stops driving the run, so the browser
   * and the queue consumer cannot race the same items or finalize twice.
   */
  dispatch?: {
    mode: () => Promise<"queue" | "client">;
    enqueue: (runId: string) => Promise<void>;
  };
}

const taskInput = z
  .object({
    prompt: z.string().max(200_000).optional(),
    messages: z.array(chatMessageSchema).min(1).optional(),
    expected: z.unknown().optional(),
    category: taskCategorySchema.optional(),
    scorer: scorerSpecSchema.optional(),
    meta: z.record(z.string(), z.unknown()).optional(),
  })
  .refine((value) => Boolean(value.prompt?.trim() || value.messages?.length), {
    message: "Each task needs a prompt or messages.",
  });

const createSuiteBody = z
  .object({
    name: z.string().min(1).max(120),
    description: z.string().max(2_000).optional(),
    source: z.enum(["manual", "upload"]).optional(),
    license: z.string().max(200).optional(),
    attribution: z.string().max(500).optional(),
    defaultScorer: scorerSpecSchema.optional(),
    tasks: z.array(taskInput).max(10_000).optional(),
    format: z.enum(["jsonl", "csv"]).optional(),
    text: z.string().optional(),
  })
  .refine((value) => Boolean(value.tasks?.length || value.text), {
    message: "Provide tasks or a file to parse.",
  });

const hfBody = z.object({
  registryKey: z.string().min(1),
  limit: z.number().int().min(1).max(HF_MAX_SAMPLE).default(100),
  seed: z.number().int().min(0).default(0),
});

const createRunBody = runConfigSchema.and(z.object({ dryRun: z.boolean().default(false) }));

const controlSchema = z.object({}).passthrough();

const compareBody = z.object({ a: z.string().min(1), b: z.string().min(1) });

export function createBenchApi(deps: BenchApiDeps): Hono {
  const app = new Hono();

  app.get("/suites", async (c) => c.json(await deps.store.listSuites()));
  app.get("/suites/registry", async (c) => c.json(HF_REGISTRY));

  app.post("/suites", async (c) => {
    const body = await readSuiteBody(c);
    let drafts;
    if (body.text) {
      const parsed = parseUpload(body.text, body.format ?? "jsonl", { defaultScorer: body.defaultScorer });
      if (parsed.tasks.length === 0) {
        throw GatewayError.badRequest(parsed.errors[0]?.message ?? "No tasks were found in that file.");
      }
      drafts = parsed.tasks;
    } else {
      drafts = (body.tasks ?? []).map((task) => ({
        messages: task.messages ?? [{ role: "user" as const, content: task.prompt! }],
        category: task.category ?? "general",
        scorer: task.scorer ?? body.defaultScorer ?? { kind: "none" as const },
        ...(task.expected === undefined ? {} : { expected: task.expected }),
        ...(task.meta ? { meta: task.meta } : {}),
      }));
    }
    const { suite, tasks } = buildSuite({
      name: body.name,
      description: body.description ?? "",
      source: body.source ?? "manual",
      license: body.license,
      attribution: body.attribution,
      tasks: drafts,
      now: deps.clock.now(),
    });
    await deps.store.insertSuite(suite, tasks);
    return c.json(suite, 201);
  });

  app.get("/suites/:id", async (c) => {
    const suite = await deps.store.getSuite(c.req.param("id"));
    if (!suite) throw GatewayError.notFound("Task set not found.");
    return c.json({ suite, tasks: await deps.store.listTasks(suite.id) });
  });

  app.delete("/suites/:id", async (c) => {
    const deleted = await deps.store.deleteSuite(c.req.param("id"));
    if (!deleted) throw GatewayError.notFound("Task set not found.");
    return c.json({ ok: true });
  });

  app.post("/suites/import/huggingface", async (c) => {
    const body = await readBody(c, hfBody);
    const entry = registryEntry(body.registryKey);
    if (!entry) throw GatewayError.badRequest("Unknown dataset. Use one from the starter registry.");
    const cachedId = `hf-${entry.key}-${body.seed}-${body.limit}`;
    const existing = await deps.store.getSuite(cachedId);
    if (existing) return c.json(existing, 200);

    const sample = await sampleHuggingFace({
      entry,
      limit: body.limit,
      seed: body.seed,
      ...(deps.hfToken ? { token: deps.hfToken } : {}),
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    });
    if (sample.error || sample.tasks.length === 0) {
      throw GatewayError.badRequest(sample.error ?? "No rows could be sampled from that dataset.");
    }
    const { suite, tasks } = buildSuite({
      id: cachedId,
      name: entry.name,
      description: `Sampled ${sample.tasks.length} tasks from ${entry.dataset}.`,
      source: "huggingface",
      license: sample.license,
      attribution: sample.attribution,
      tasks: sample.tasks,
      now: deps.clock.now(),
    });
    await deps.store.insertSuite(suite, tasks);
    return c.json(suite, 201);
  });

  app.post("/runs", async (c) => {
    const body = await readBody(c, createRunBody);
    const suite = await deps.store.getSuite(body.suiteId);
    if (!suite) throw GatewayError.notFound("Task set not found.");
    if (body.judge) {
      const modelIds = body.candidates.flatMap((candidate) => (candidate.kind === "model" ? [candidate.modelId] : []));
      if (modelIds.includes(body.judge.model) && !body.judge.allowCandidateJudge) {
        throw GatewayError.badRequest("The AI grader can't also be a model in the benchmark.", "judge.model");
      }
    }

    // Pinned comparisons must name the serving stack up front. Creating a run
    // that can only fail every item wastes the user's budget step.
    if (body.pinProvider && body.candidates.some((candidate) => candidate.kind === "model" && !candidate.providerId)) {
      throw GatewayError.badRequest("Pinned model comparisons need a provider for every model.", "candidates");
    }

    const tasks = await deps.store.listTasks(suite.id);
    const problem = validateCandidates(body, tasks, deps);
    if (problem) throw GatewayError.badRequest(problem.message, problem.field);

    if (body.dryRun) {
      const estimate = estimateRun({
        tasks,
        config: body,
        pricing: deps.pricing ?? (() => null),
        judgePricing: body.judge ? deps.pricing?.(body.judge.model) : undefined,
        tokenEstimate: (messages) => messages.reduce((sum, message) => sum + Math.ceil(message.content.length / 4), 0) + 16,
      });
      return c.json({ dryRun: true, estimate, defaultBudgetUsd: Math.max(0.01, Number((estimate.estimatedUsd * 1.5).toFixed(4))) });
    }

    const run = await deps.engine.createRun({ suiteId: suite.id, config: body });
    return c.json(run, 201);
  });

  app.get("/runs", async (c) => c.json(await deps.store.listRuns()));

  app.get("/runs/:id", async (c) => {
    const run = await requireRun(deps.store, c.req.param("id"));
    const counts = await deps.store.countItems(run.id);
    const total = Math.max(1, counts.pending + counts.leased + counts.done + counts.failed + counts.skipped);
    return c.json({
      run,
      counts,
      progressPct: Math.round(((counts.done + counts.failed + counts.skipped) / total) * 100),
      // Tell the console who drives the run so it polls instead of stepping.
      driver: (await deps.dispatch?.mode()) ?? "client",
    });
  });

  app.post("/runs/:id/start", async (c) => {
    await readBody(c, controlSchema);
    const run = await requireRun(deps.store, c.req.param("id"));
    const alreadyRunning = run.status === "running";
    const started = alreadyRunning ? run : await deps.engine.start(run.id);
    if (!alreadyRunning) await dispatchRun(deps, started.id);
    return c.json(started);
  });

  app.post("/runs/:id/step", async (c) => {
    await readBody(c, controlSchema);
    if ((await deps.dispatch?.mode()) === "queue") {
      // The queue consumer owns stepping here. Report progress without driving
      // it, so the console keeps polling while one driver does the work.
      const run = await requireRun(deps.store, c.req.param("id"));
      return c.json({
        step: {
          executed: 0,
          status: run.status,
          done: run.status === "completed",
          needsFinalize: false,
          spendPico: run.spendPico,
          stoppedAtBudget: run.stoppedAtBudget,
        },
        run,
      });
    }
    let run = await requireRun(deps.store, c.req.param("id"));
    if (run.status === "ready") run = await deps.engine.start(run.id);
    const step = await deps.engine.runStep(run.id);
    if (step.needsFinalize && deps.inlineFinalize !== false) {
      const finalized = await deps.engine.finalize(run.id);
      return c.json({ step: { ...step, status: finalized.status, done: true, needsFinalize: false }, run: finalized });
    }
    return c.json({ step, run: await requireRun(deps.store, run.id) });
  });

  app.post("/runs/:id/finalize", async (c) => {
    await readBody(c, controlSchema);
    const run = await requireRun(deps.store, c.req.param("id"));
    if (run.status === "completed") return c.json(run);
    if (run.status !== "finalizing") {
      throw GatewayError.badRequest(`Cannot finalize a ${run.status} benchmark.`);
    }
    return c.json(await deps.engine.finalize(run.id));
  });

  app.post("/runs/:id/pause", async (c) => {
    await readBody(c, controlSchema);
    return c.json(await deps.engine.pause(c.req.param("id")));
  });

  app.post("/runs/:id/resume", async (c) => {
    await readBody(c, controlSchema);
    const resumed = await deps.engine.resume(c.req.param("id"));
    await dispatchRun(deps, resumed.id);
    return c.json(resumed);
  });

  app.post("/runs/:id/cancel", async (c) => {
    await readBody(c, controlSchema);
    return c.json(await deps.engine.cancel(c.req.param("id")));
  });

  app.post("/runs/:id/clone", async (c) => {
    await readBody(c, controlSchema);
    return c.json(await deps.engine.clone(c.req.param("id")), 201);
  });

  app.delete("/runs/:id", async (c) => {
    const deleted = await deps.store.deleteRun(c.req.param("id"));
    if (!deleted) throw GatewayError.notFound("Benchmark not found.");
    return c.json({ ok: true });
  });

  app.get("/runs/:id/items", async (c) => {
    const run = await requireRun(deps.store, c.req.param("id"));
    const filter = c.req.query("filter") ?? "all";
    const cursor = c.req.query("cursor") || null;
    const limit = Math.min(200, Math.max(1, Number(c.req.query("limit") ?? 50)));
    const candidate = c.req.query("candidate");
    const page = await deps.store.listItems(
      run.id,
      {
        ...(filter === "wrong" ? { wrong: true } : {}),
        ...(filter === "errors" ? { errors: true } : {}),
        ...(candidate ? { candidateKey: candidate } : {}),
      },
      cursor,
      limit,
    );
    return c.json(page);
  });

  app.get("/runs/:id/export", async (c) => {
    const run = await requireRun(deps.store, c.req.param("id"));
    const items = await deps.store.listRunItems(run.id);
    const format = c.req.query("format") === "csv" ? "csv" : "json";
    if (format === "csv") {
      const header = "taskId,candidate,repeat,state,score,tokensIn,tokensOut,costUsd,ttfbMs,totalMs,error";
      const rows = items.map((item) =>
        [
          item.taskId,
          item.candidateKey,
          item.repeatIdx,
          item.state,
          item.score ?? "",
          item.tokensIn ?? "",
          item.tokensOut ?? "",
          item.costPico / 1_000_000_000_000,
          item.ttfbMs ?? "",
          item.totalMs ?? "",
          item.error ?? "",
        ]
          .map(csvCell)
          .join(","),
      );
      return new Response([header, ...rows].join("\n"), {
        headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${run.id}.csv"` },
      });
    }
    return c.json({ run, summary: run.summary, manifest: run.manifest, items });
  });

  /**
   * One JSONL row per item for router training: which model served the task,
   * what it scored, and what it cost. Prompts stay out of the file; join on
   * taskId inside the suite when labels are needed alongside the text.
   */
  app.get("/runs/:id/labels", async (c) => {
    const run = await requireRun(deps.store, c.req.param("id"));
    const items = await deps.store.listRunItems(run.id);
    const tasks = new Map((await deps.store.listTasks(run.suiteId)).map((task) => [task.id, task]));
    const rows = items.map((item) =>
      JSON.stringify({
        runId: run.id,
        taskId: item.taskId,
        category: tasks.get(item.taskId)?.category ?? null,
        scorer: tasks.get(item.taskId)?.scorer.kind ?? null,
        candidate: item.candidateKey,
        repeat: item.repeatIdx,
        state: item.state,
        score: item.score,
        servedModel: item.servedModel,
        endpointId: item.endpointId,
        providerServed: item.providerServed,
        tokensIn: item.tokensIn,
        tokensOut: item.tokensOut,
        costPico: item.costPico + item.judgeCostPico,
        error: item.error,
      }),
    );
    return new Response(`${rows.join("\n")}\n`, {
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Content-Disposition": `attachment; filename="${run.id}-labels.jsonl"`,
      },
    });
  });

  app.post("/runs/:id/report", async (c) => {
    const body = await readBody(c, z.object({ router: z.string(), baseline: z.string() }));
    const report = await deps.engine.report(c.req.param("id"), body.router, body.baseline);
    if (!report) throw GatewayError.badRequest("The router and baseline have no paired tasks.");
    return c.json(report);
  });

  /**
   * Replays a finished run as a cascade: the cheap candidate answers first and
   * escalates to the strong one when its answer fails an answer-free check.
   * No provider calls; it reuses stored outputs.
   */
  app.get("/runs/:id/cascade", async (c) => {
    const run = await requireRun(deps.store, c.req.param("id"));
    const items = await deps.store.listRunItems(run.id);
    let cheap = c.req.query("cheap");
    let strong = c.req.query("strong");
    if (!cheap || !strong) {
      const pair = pickCascadePair(items);
      if (!pair) throw GatewayError.badRequest("A cascade replay needs at least two models in the run.", "cheap");
      ({ cheap, strong } = pair);
    }
    if (cheap === strong) throw GatewayError.badRequest("Choose two different candidates.", "strong");
    const report = replayCascade({ items, tasks: await deps.store.listTasks(run.suiteId), cheap, strong });
    if (!report) throw GatewayError.badRequest("These candidates have no finished tasks in common.");
    return c.json(report);
  });

  app.post("/runs/:id/compare", async (c) => {
    const body = await readBody(c, compareBody);
    const run = await requireRun(deps.store, c.req.param("id"));
    const comparison = compareCandidates({
      items: await deps.store.listRunItems(run.id),
      tasks: await deps.store.listTasks(run.suiteId),
      a: body.a,
      b: body.b,
      seed: run.config.sampleSeed,
    });
    if (!comparison) throw GatewayError.badRequest("These models have no tasks in common.");
    return c.json(comparison);
  });

  return app;
}

/**
 * Refuse a run that is guaranteed to fail every item: an unknown model, a
 * provider that does not serve the model, a missing key, an unknown rubric, or
 * a judge model outside the catalog. Catching it at creation keeps the budget
 * from being spent on predictable errors.
 */
export function validateCandidates(
  config: z.infer<typeof createRunBody>,
  tasks: readonly { scorer: { kind: string; rubricId?: string } }[],
  deps: Pick<BenchApiDeps, "catalog" | "configuredProviders">,
): { message: string; field?: string } | null {
  const catalog = deps.catalog;
  if (catalog) {
    for (const candidate of config.candidates) {
      if (candidate.kind !== "model") continue;
      const model = catalog.getModel(candidate.modelId);
      if (!model) return { message: `Unknown model "${candidate.modelId}".`, field: "candidates" };
      if (!candidate.providerId) continue;
      const provider = catalog.getProvider(candidate.providerId);
      if (!provider) return { message: `Unknown provider "${candidate.providerId}".`, field: "candidates" };
      const serves = catalog
        .getEndpoints(model.id)
        .some((endpoint) => endpoint.providerId === candidate.providerId);
      if (!serves) {
        return {
          message: `Provider "${candidate.providerId}" does not serve ${model.id}.`,
          field: "candidates",
        };
      }
      if (config.pinProvider && deps.configuredProviders && !deps.configuredProviders.has(candidate.providerId)) {
        return {
          message: `Provider "${candidate.providerId}" has no key configured, so a pinned comparison would fail.`,
          field: "candidates",
        };
      }
    }
    if (config.judge && !catalog.getModel(config.judge.model)) {
      return { message: `The AI grader model "${config.judge.model}" is not in the catalog.`, field: "judge.model" };
    }
  }

  if (config.judge && !isRubricId(config.judge.rubricId)) {
    return { message: `Unknown rubric "${config.judge.rubricId}".`, field: "judge.rubricId" };
  }
  for (const task of tasks) {
    if (task.scorer.kind !== "judge") continue;
    const rubricId = task.scorer.rubricId ?? "";
    if (!isRubricId(rubricId)) {
      return { message: `A task uses the judge scorer with an unknown rubric "${rubricId}".`, field: "suiteId" };
    }
    // Without a grader every one of these tasks would fail after its paid call.
    if (!config.judge) {
      return { message: "This task set is graded by an AI grader. Choose a grader model.", field: "judge.model" };
    }
  }
  return null;
}

async function requireRun(store: BenchStore, id: string): Promise<BenchRun> {
  const run = await store.getRun(id);
  if (!run) throw GatewayError.notFound("Benchmark not found.");
  return run;
}

/**
 * Suite uploads carry a JSON envelope around up to 5 MB of text. Reject an
 * oversized body before `JSON.parse` ever sees it: parsing first would allocate
 * a copy of every task for a request we are going to refuse anyway.
 */
const MAX_SUITE_BODY_BYTES = UPLOAD_LIMITS.maxBytes + 64 * 1024;

async function readSuiteBody(c: Context) {
  const declared = Number(c.req.header("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_SUITE_BODY_BYTES) {
    throw GatewayError.payloadTooLarge("Benchmark uploads are limited to 5 MB.");
  }
  const raw = await c.req.text();
  if (raw.length > MAX_SUITE_BODY_BYTES) {
    throw GatewayError.payloadTooLarge("Benchmark uploads are limited to 5 MB.");
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    throw GatewayError.badRequest("The request body is not valid JSON.");
  }
  const parsed = createSuiteBody.safeParse(parsedJson);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw GatewayError.badRequest(issue?.message ?? "Invalid request body.", issue?.path.join("."));
  }
  return parsed.data;
}

/** Send the first queue message when a Queues binding owns this run. */
async function dispatchRun(deps: BenchApiDeps, runId: string): Promise<void> {
  if (!deps.dispatch) return;
  if ((await deps.dispatch.mode()) !== "queue") return;
  await deps.dispatch.enqueue(runId);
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

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
