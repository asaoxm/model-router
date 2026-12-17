import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { createOllamaPromptOptimizer } from "../../server/adapters/ollama-optimizer";
import { median, p95, pairedBootstrapCI } from "../../server/bench/stats/bootstrap";
import { baselineRewrite, type PromptRewrite } from "../../server/router/prompt-optimize";
import { promptOptimizationInputSchema } from "../../src/lib/api/schemas";
import { sha256 } from "../data/curation";
import { createLocalPanelPlanner, PANEL_TAGS } from "./panel-policies";
import {
  PUBLIC_DEVELOPMENT_DIRECTORY, PUBLIC_SOURCES, readPublicDevelopment,
  scorePublicDevelopment, type PublicDevelopmentTask,
} from "./public-development";

const ORIGIN = "http://127.0.0.1:11434";
const SEED = 20261129;
const EDITOR = "qwen3.5:2b";
const ANSWERER = "qwen3.5:4b-q4_K_M";
const SOURCE_SHA256 = "ccdfddeb938b2a7375520d3f6eefebcf703fc73c13ae1f5e2fcc21ccc7c4b57c";
const path = (name: string) => join(PUBLIC_DEVELOPMENT_DIRECTORY, name);
const versionSchema = z.object({ version: z.string() });
const rosterSchema = z.object({
  models: z.array(z.object({
    name: z.string(), digest: z.string().regex(/^[a-f0-9]{64}$/),
    details: z.object({ context_length: z.number().optional() }),
    capabilities: z.array(z.string()).optional(),
  })),
});
const tokenSchema = z.object({
  prompt_eval_count: z.number().int().nonnegative().optional(),
  eval_count: z.number().int().nonnegative().optional(),
});
const replySchema = tokenSchema.extend({
  model: z.string(), done: z.literal(true), message: z.object({ content: z.string() }),
});
const outcomesSchema = rosterSchema.extend({
  datasetSha256: z.literal(SOURCE_SHA256), ollamaVersion: z.string(),
  generation: z.object({ temperature: z.literal(0), num_ctx: z.literal(1_024), num_predict: z.literal(160), seed: z.literal(SEED) }),
});

async function ollama(pathname: "/api/tags" | "/api/version" | "/api/chat", body?: unknown) {
  const response = await fetch(ORIGIN + pathname, {
    redirect: "error", signal: AbortSignal.timeout(50_000),
    ...(body ? { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}),
  });
  if (!response.ok) throw new Error(`Ollama returned HTTP ${response.status} on ${pathname}.`);
  return response.json();
}

const manifest = readPublicDevelopment(await readFile(path("development.json"), "utf8"));
if (manifest.datasetSha256 !== SOURCE_SHA256) throw new Error("Optimizer fixtures differ from the frozen development corpus.");
const tasks = PUBLIC_SOURCES.flatMap(({ key }) => {
  const ranked = manifest.tasks.filter(({ source }) => source === key)
    .map((task) => ({ task, rank: sha256(`${SEED}:${task.id}`) }))
    .sort((left, right) => left.rank.localeCompare(right.rank));
  const seen = new Set<string>();
  const selected: PublicDevelopmentTask[] = [];
  for (const { task } of ranked) {
    if (seen.has(task.family)) continue;
    seen.add(task.family);
    selected.push(task);
    if (selected.length === 8) break;
  }
  if (selected.length !== 8) throw new Error(`Missing distinct optimizer fixture families for ${key}.`);
  return selected;
});
const outcomes = outcomesSchema.parse(JSON.parse(await readFile(path("outcomes.json"), "utf8")));
const [reportedVersion, tags] = await Promise.all([ollama("/api/version"), ollama("/api/tags")]);
const { version } = versionSchema.parse(reportedVersion);
const { models } = rosterSchema.parse(tags);
const modelDigests = Object.fromEntries(PANEL_TAGS.map((model) => {
  const installed = models.find(({ name }) => name === model);
  const frozen = outcomes.models.find(({ name }) => name === model);
  if (version !== outcomes.ollamaVersion || !installed || installed.digest !== frozen?.digest) {
    throw new Error(`The pinned Ollama runtime or model changed for ${model}.`);
  }
  return [model, installed.digest];
}));
const smart = createLocalPanelPlanner(outcomes.models, SEED);

type Usage = { inputTokens: number | null; outputTokens: number | null };
type OptimizerCase = {
  task: PublicDevelopmentTask;
  baseline: PromptRewrite;
  optimized: PromptRewrite;
  editorUsage: Usage | null;
  editorCalled: boolean;
  rewriteMs: number;
};
function usage(tokens: z.infer<typeof tokenSchema>): Usage {
  return { inputTokens: tokens.prompt_eval_count ?? null, outputTokens: tokens.eval_count ?? null };
}
let editorUsage: Usage | null = null;
let editorCalled = false;
const rewrite = createOllamaPromptOptimizer({
  fetchImpl: async (endpoint, options) => {
    editorCalled = true;
    const response = await fetch(endpoint, options);
    if (response.ok) {
      const telemetry = tokenSchema.safeParse(await response.clone().json().catch(() => null));
      if (telemetry.success) editorUsage = usage(telemetry.data);
    }
    return response;
  },
});
const variants: OptimizerCase[] = [];
for (const task of tasks) {
  const input = promptOptimizationInputSchema.parse({ prompt: task.prompt });
  const baseline = baselineRewrite(input);
  editorUsage = null;
  editorCalled = false;
  const started = performance.now();
  const optimized = await rewrite(input);
  variants.push({ task, baseline, optimized, editorUsage, editorCalled, rewriteMs: performance.now() - started });
  if (variants.length % 8 === 0) console.error(`Prepared ${variants.length} of ${tasks.length} optimizer cases.`);
}

async function answer(task: PublicDevelopmentTask, prompt: string, model: string) {
  const started = performance.now();
  const reply = replySchema.parse(await ollama("/api/chat", {
    model, messages: [{ role: "user", content: prompt }], think: false, stream: false,
    keep_alive: "60s", options: outcomes.generation,
  }));
  if (reply.model !== model) throw new Error("Ollama served a different answering model.");
  return { pass: scorePublicDevelopment(task, reply.message.content), wallMs: performance.now() - started, ...usage(reply) };
}

async function scoreVariants({ task, baseline, optimized, editorUsage, editorCalled, rewriteMs }: OptimizerCase) {
  const cache = new Map<string, Awaited<ReturnType<typeof answer>>>();
  const evaluate = async (prompt: string, model: string = ANSWERER) => {
    const key = JSON.stringify([model, prompt]);
    const prior = cache.get(key);
    if (prior) return prior;
    const result = await answer(task, prompt, model);
    cache.set(key, result);
    return result;
  };
  const evaluateRoute = async (prompt: string) => {
    const started = performance.now();
    const model = smart(prompt, outcomes.generation.num_predict, "router/smart")[0];
    if (!model) throw new Error("The Smart planner produced no eligible local candidate.");
    const planMs = performance.now() - started;
    return { model, planMs, ...await evaluate(prompt, model) };
  };
  const original = await evaluate(task.prompt);
  const baselineChanged = baseline.optimizedPrompt !== task.prompt;
  const rewriteChanged = optimized.optimizedPrompt !== task.prompt;
  const deterministic = await evaluate(baseline.optimizedPrompt);
  const qwen = await evaluate(optimized.optimizedPrompt);
  const smartOriginal = await evaluateRoute(task.prompt);
  const smartRewrite = await evaluateRoute(optimized.optimizedPrompt);
  return {
    id: task.id, source: task.source, original, deterministic, qwen, smartOriginal, smartRewrite, baselineChanged, rewriteChanged,
    rewriteMs, editorCalled, editorUsage, editorAccepted: optimized.source === "ollama",
    fallbackReason: optimized.notes[0] ?? null, clarification: optimized.clarifyingQuestion !== null,
  };
}

const rows: Awaited<ReturnType<typeof scoreVariants>>[] = [];
for (const variant of variants) {
  rows.push(await scoreVariants(variant));
  if (rows.length % 8 === 0) console.error(`Scored ${rows.length} of ${tasks.length} optimizer cases.`);
}
const arms = ["original", "deterministic", "qwen", "smartOriginal", "smartRewrite"] as const;
const compare = (left: typeof arms[number], right: typeof arms[number]) => {
  const pairs = rows.map((row) => ({ a: row[left].pass, b: row[right].pass }));
  return {
    improved: pairs.filter(({ a, b }) => a > b).length,
    regressed: pairs.filter(({ a, b }) => a < b).length,
    ...pairedBootstrapCI(pairs, { seed: SEED }),
  };
};
const called = rows.filter(({ editorCalled }) => editorCalled);
const smartMs = rows.map(({ smartOriginal }) => smartOriginal.planMs + smartOriginal.wallMs);
const smartRewriteMs = rows.map(({ smartRewrite, rewriteMs }) => smartRewrite.planMs + smartRewrite.wallMs + rewriteMs);
function totalTokens(counts: readonly (number | null | undefined)[]) {
  if (counts.some((count) => count == null)) return null;
  return counts.reduce<number>((sum, count) => sum + count!, 0);
}
const report = {
  version: "routerlm-optimizer-eval-v2", seed: SEED, datasetSha256: SOURCE_SHA256,
  ollamaVersion: version, modelDigests, editor: EDITOR, answeringOptions: outcomes.generation, tasks: rows.length,
  accuracy: Object.fromEntries(arms.map((arm) => [arm, rows.filter((row) => row[arm].pass).length])),
  qwenVsOriginal: compare("qwen", "original"),
  qwenVsDeterministic: compare("qwen", "deterministic"),
  smartRewriteVsOriginal: compare("smartRewrite", "smartOriginal"),
  smartModelChanges: rows.filter(({ smartOriginal, smartRewrite }) => smartOriginal.model !== smartRewrite.model).length,
  smartWallMs: { median: median(smartMs), p95: p95(smartMs) },
  smartWithRewriteWallMs: { median: median(smartRewriteMs), p95: p95(smartRewriteMs) },
  smartTokens: {
    input: totalTokens(rows.map(({ smartOriginal }) => smartOriginal.inputTokens)),
    output: totalTokens(rows.map(({ smartOriginal }) => smartOriginal.outputTokens)),
  },
  smartWithRewriteTokens: {
    input: totalTokens(rows.flatMap(({ smartRewrite, editorUsage, editorCalled }) =>
      [smartRewrite.inputTokens, editorCalled ? editorUsage?.inputTokens : 0])),
    output: totalTokens(rows.flatMap(({ smartRewrite, editorUsage, editorCalled }) =>
      [smartRewrite.outputTokens, editorCalled ? editorUsage?.outputTokens : 0])),
  },
  called: called.length,
  accepted: rows.filter(({ editorAccepted }) => editorAccepted).length,
  changed: rows.filter(({ rewriteChanged }) => rewriteChanged).length,
  asked: rows.filter(({ clarification }) => clarification).length,
  rewriteWallMs: { median: median(called.map(({ rewriteMs }) => rewriteMs)), p95: p95(called.map(({ rewriteMs }) => rewriteMs)) },
  rows,
};
await writeFile(path("optimizer-report.json.part"), JSON.stringify(report, null, 2) + "\n");
await rename(path("optimizer-report.json.part"), path("optimizer-report.json"));
const { rows: _rows, ...summary } = report;
console.log(JSON.stringify(summary, null, 2));
