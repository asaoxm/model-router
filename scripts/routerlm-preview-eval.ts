import { mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { median, p95, pairedBootstrapCI } from "../server/bench/stats/bootstrap";
import { mcnemarExact } from "../server/bench/stats/mcnemar";
import { CatalogIndex } from "../server/catalog/index";
import { canonicalJson } from "../server/core/rng";
import { defaultPolicy } from "../server/router/policy";
import type { RouteRequest } from "../server/router/stages";
import { sha256 } from "../training/data/curation";
import { previewCatalog } from "../training/towers/catalog-preview";
import { LOCAL_STUDY_DIRECTORY, LOCAL_STUDY_PROTOCOL, readLocalStudy } from "../training/towers/local-study-data";
import { PANEL_TAGS } from "../training/towers/panel-policies";
import { discoverPreviewOllama, OLLAMA_PREVIEW_PROVIDER_ID, withPreviewOllama } from "../training/towers/preview-ollama-roster";
import { LOCAL_PREVIEW_MODEL, planWithLocalLlm } from "../training/towers/preview-planner";
import { PUBLIC_DEVELOPMENT_DIRECTORY, PUBLIC_SOURCES, readPublicDevelopment } from "../training/towers/public-development";

const VERSION = "routerlm-preview-diagnostic-v1";
const SEED = 29112026;
const DATASET = "46218ab507c2cbdcee0946cb9256a3ed8752350a934ee41bc977849d3f078ad4";
const OUT = "training/data/exports/routerlm-catalog-preview";
const recordFile = join(OUT, "diagnostic-choices.json");
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const rosterSchema = z.array(z.object({ name: z.string(), digest: sha })).length(PANEL_TAGS.length);
const captureSchema = z.object({
  protocol: z.literal(LOCAL_STUDY_PROTOCOL), datasetSha256: sha, ollamaVersion: z.string(),
  generation: z.object({ temperature: z.literal(0), num_ctx: z.literal(1024), num_predict: z.literal(160), seed: z.literal(20261129) }),
  models: rosterSchema, observations: z.array(z.unknown()).length(0),
});
const outcomeSchema = z.object({
  datasetSha256: sha, modelDigest: sha,
  observations: z.array(z.object({ taskId: z.string(), modelId: z.string(), score: z.union([z.literal(0), z.literal(1)]) })),
});
const catalogTopThree = z.array(z.string()).length(3);
const decisionSchema = z.object({
  id: sha, offered: z.array(z.string()).max(PANEL_TAGS.length), catalog: catalogTopThree, preview: catalogTopThree,
  localModelUsed: z.boolean(), reranked: z.boolean(), plannerMs: z.number().nonnegative(),
});
const choicesSchema = z.object({
  protocol: z.literal(VERSION), inputSha256: sha, rows: z.array(decisionSchema),
});
type Choice = z.infer<typeof decisionSchema>;

async function atomicSave(path: string, value: unknown) {
  const part = `${path}.${process.pid}.part`;
  await writeFile(part, JSON.stringify(value, null, 2) + "\n");
  await rename(part, path);
}

const replay = process.argv[2] === "--replay" && process.argv.length === 3;
if (process.argv.length > 2 && !replay) throw new Error("Pass --replay to summarize the saved choices offline.");
const [previousText, studyText, captureText, ...shardTexts] = await Promise.all([
  join(PUBLIC_DEVELOPMENT_DIRECTORY, "development.json"), join(LOCAL_STUDY_DIRECTORY, "dataset.json"),
  join(LOCAL_STUDY_DIRECTORY, "outcomes.json"),
  ...PANEL_TAGS.map((_, index) => join(LOCAL_STUDY_DIRECTORY, `scores-${index}.json`)),
].map((file) => readFile(file, "utf8")));
const study = readLocalStudy(studyText!, readPublicDevelopment(previousText!));
if (study.datasetSha256 !== DATASET) throw new Error("The predeclared local study freeze changed.");
const capture = captureSchema.parse(JSON.parse(captureText!));
const tasks = new Set(study.tasks.map(({ id }) => id));
if (capture.datasetSha256 !== sha256(canonicalJson(study.tasks)) || capture.models.some(({ name }, index) => name !== PANEL_TAGS[index])) {
  throw new Error("The measured roster or task freeze changed.");
}
const observed = new Map([...tasks].map((id) => [id, new Map<string, number>()]));
for (const [index, shardText] of shardTexts.entries()) {
  const shard = outcomeSchema.parse(JSON.parse(shardText));
  const model = capture.models[index]!;
  if (shard.datasetSha256 !== capture.datasetSha256 || shard.modelDigest !== model.digest || shard.observations.length !== tasks.size) {
    throw new Error("One of the measured model shards does not match the study.");
  }
  for (const { taskId, modelId, score } of shard.observations) {
    const cells = observed.get(taskId);
    if (!cells || modelId !== model.name || cells.has(modelId)) throw new Error("A captured score has ambiguous identity.");
    cells.set(modelId, score);
  }
}
const cohort = PUBLIC_SOURCES.flatMap(({ key }) => {
  const usedFamilies = new Set<string>();
  return study.tasks.filter(({ source, split }) => source === key && split === "development")
    .map((task) => ({ task, order: sha256(`${SEED}:${task.id}`) }))
    .sort((a, b) => a.order.localeCompare(b.order))
    .filter(({ task }) => {
      if (usedFamilies.has(task.family)) return false;
      usedFamilies.add(task.family);
      return true;
    }).slice(0, 8).map(({ task }) => ({ ...task, hash: sha256(task.id) }));
});
if (cohort.length !== 24) throw new Error("The diagnostic needs eight independent families per source.");
const code = await Promise.all(["catalog-preview.ts", "preview-planner.ts", "preview-ollama-roster.ts"].map((file) =>
  readFile(join("training/towers", file), "utf8").then(sha256)));
const inputSha256 = sha256(canonicalJson({
  version: VERSION, study: DATASET, capture: sha256(captureText!), scores: shardTexts.map(sha256),
  prompts: cohort.map(({ hash }) => hash), code,
}));
const allowedTags = new Set(PANEL_TAGS);
const cohortByHash = new Map(cohort.map((task) => [task.hash, task]));
const choices = new Map<string, Choice>();
try {
  const saved = choicesSchema.parse(JSON.parse(await readFile(recordFile, "utf8")));
  if (saved.inputSha256 !== inputSha256) throw new Error("Saved preview choices use a different dataset or planner version.");
  for (const row of saved.rows) {
    const valid = [row.catalog, row.preview, row.offered].every((values) =>
      new Set(values).size === values.length && values.every((tag) => allowedTags.has(tag)));
    if (!valid || !cohortByHash.has(row.id) || choices.has(row.id) ||
      (row.reranked && (!row.localModelUsed || row.offered.length < 3))) {
      throw new Error("Saved preview choices do not match the diagnostic roster.");
    }
    choices.set(row.id, row);
  }
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT" || replay) throw error;
}

async function runMissing() {
  const response = await fetch("http://127.0.0.1:11434/api/version", { redirect: "error", signal: AbortSignal.timeout(3_000) });
  if (!response.ok || z.object({ version: z.string() }).parse(await response.json()).version !== capture.ollamaVersion) {
    throw new Error("Use the same loopback Ollama release that produced the measured outcomes.");
  }
  const installed = await discoverPreviewOllama();
  const manifest = new Map(installed.map(({ tag, digest }) => [tag as string, digest]));
  if (installed.length !== capture.models.length || capture.models.some(({ name, digest }) => manifest.get(name) !== digest) ||
      !manifest.has(LOCAL_PREVIEW_MODEL)) throw new Error("The eight measured Ollama builds are required for the diagnostic.");
  const now = Date.now();
  const empty = CatalogIndex.fromSnapshot({
    version: VERSION, generatedAt: now,
    source: { name: VERSION, url: "http://127.0.0.1:11434", license: "local metadata", attribution: "Ollama" },
    counts: { models: 0, endpoints: 0, providers: 0 }, models: [], endpoints: [], providers: [],
  });
  const catalog = withPreviewOllama(empty, installed.map((model) => ({
    ...model, contextLength: Math.min(model.contextLength, capture.generation.num_ctx),
  })), now);
  const ctx = { catalog, policy: defaultPolicy(), configuredProviders: new Set([OLLAMA_PREVIEW_PROVIDER_ID]), seed: SEED, now };
  const tags = new Map(catalog.listModels().map(({ id }) => [id, catalog.getEndpoints(id)[0]!.upstreamModelId]));
  function tagFor(modelId: string): string {
    const tag = tags.get(modelId);
    if (!tag) throw new Error("Preview proposed a model outside the measured roster.");
    return tag;
  }
  for (const task of cohort) {
    if (choices.has(task.hash)) continue;
    const request: RouteRequest = { model: "router/smart", messages: [{ role: "user", content: task.prompt }],
      inputModalities: ["text"], max_tokens: capture.generation.num_predict };
    const baseline = await previewCatalog(request, ctx, null);
    let offered: string[] = [];
    let plannerMs = 0;
    const predicted = await previewCatalog(request, ctx, async (input) => {
      offered = input.candidates.map(({ id }) => tagFor(id));
      const start = performance.now();
      const result = await planWithLocalLlm(input);
      plannerMs = performance.now() - start;
      return result;
    });
    const localModelUsed = predicted.planner.source === "ollama";
    const selection = decisionSchema.parse({
      id: task.hash, offered, catalog: baseline.available.map(({ modelId }) => tagFor(modelId)),
      preview: predicted.available.map(({ modelId }) => tagFor(modelId)),
      localModelUsed, reranked: localModelUsed && predicted.planner.reranked, plannerMs,
    });
    choices.set(task.hash, selection);
    await atomicSave(recordFile, { protocol: VERSION, inputSha256, rows: [...choices.values()] });
    if (choices.size % 8 === 0) console.error(`Measured planner choices for ${choices.size}/${cohort.length} prompts.`);
  }
}

if (choices.size < cohort.length) {
  if (replay) throw new Error("The live preview diagnostic is incomplete.");
  await mkdir(OUT, { recursive: true });
  const lockPath = join(OUT, "diagnostic.lock");
  const lock = await open(lockPath, "wx");
  try {
    await lock.writeFile(String(process.pid));
    await runMissing();
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}

const train = study.tasks.filter(({ split }) => split === "train");
const fixed = PANEL_TAGS.map((tag) => ({ tag, passes: train.filter(({ id }) => observed.get(id)!.get(tag) === 1).length }))
  .sort((a, b) => b.passes - a.passes || a.tag.localeCompare(b.tag)).slice(0, 3).map(({ tag }) => tag);
const scored = cohort.map((task) => {
  const decision = choices.get(task.hash)!;
  const scores = observed.get(task.id)!;
  const passOne = (picks: readonly string[]) => Number(scores.get(picks[0]!) === 1);
  const passThree = (picks: readonly string[]) => Number(picks.some((tag) => scores.get(tag) === 1));
  return { ...decision, source: task.source,
    first: [passOne(decision.catalog), passOne(decision.preview), passOne(fixed)],
    three: [passThree(decision.catalog), passThree(decision.preview), passThree(fixed)],
    shortlistOracle: passThree(decision.offered), fullOracle: passThree(PANEL_TAGS),
  };
});
function compare(field: "first" | "three") {
  const c = scored.map((row) => ({ a: row[field][1]!, b: row[field][0]! }));
  const gains = c.filter(({ a, b }) => a > b).length;
  const losses = c.filter(({ a, b }) => a < b).length;
  return { gains, losses, paired: pairedBootstrapCI(c, { seed: SEED }), pValue: mcnemarExact(gains, losses) };
}
const total = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0);
function describe(rows: typeof scored) {
  return Object.fromEntries(["catalog", "preview", "fixed"].map((label, index) => [
    label, { first: total(rows.map((row) => row.first[index]!)), atThree: total(rows.map((row) => row.three[index]!)) },
  ]));
}
const elapsed = scored.filter(({ plannerMs }) => plannerMs > 0).map(({ plannerMs }) => plannerMs);
const report = {
  protocol: VERSION, inputSha256, seed: SEED, tasks: cohort.length,
  targetModels: capture.models, scoreProtocol: capture.generation, plannerModel: LOCAL_PREVIEW_MODEL,
  trainSelectedFixed: fixed, pass: describe(scored),
  bySource: Object.fromEntries(PUBLIC_SOURCES.map(({ key }) => [key, describe(scored.filter(({ source }) => source === key))])),
  localModelResponses: scored.filter(({ localModelUsed }) => localModelUsed).length,
  reranked: scored.filter((row) => row.reranked).length,
  distinctFirstChoices: scored.filter((row) => row.catalog[0] !== row.preview[0]).length,
  shortlistOracle: total(scored.map((row) => row.shortlistOracle)), fullOracle: total(scored.map((row) => row.fullOracle)),
  firstComparison: compare("first"), topThreeComparison: compare("three"),
  plannerMs: { median: median(elapsed), p95: p95(elapsed) },
};
await atomicSave(join(OUT, "diagnostic-report.json"), report);
console.log(JSON.stringify({
  tasks: report.tasks, localModelResponses: report.localModelResponses, pass: report.pass,
  shortlistOracle: report.shortlistOracle, fullOracle: report.fullOracle,
  firstComparison: report.firstComparison, topThreeComparison: report.topThreeComparison, plannerMs: report.plannerMs,
}, null, 2));
