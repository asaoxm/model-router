import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { loadCatalogIndex } from "../server/catalog/load";
import { canonicalJson } from "../server/core/rng";
import { sha256 } from "../training/data/curation";
import {
  combineProxPanels, projectProxShard, PROX_MODELS, PROX_SOURCE, PROX_SUBJECTS,
  proxBlobSchema, proxShardSchema, verifyProxBlob,
} from "../training/towers/prox-data";
import { evaluateProxPanel } from "../training/towers/prox-eval";

const PROJECTION = "routerlm-prox-projection-v1";
const CACHE = "training/data/cache/routerlm-published-panel";
const OUT = "training/data/exports/routerlm-published-panel";
const hub = "https://huggingface.co";
const tree = `${hub}/api/datasets/${PROX_SOURCE.repo}/tree/${PROX_SOURCE.revision}`;
const resolve = `${hub}/datasets/${PROX_SOURCE.repo}/resolve/${PROX_SOURCE.revision}`;
const blobCachePath = `/api/resolve-cache/datasets/${PROX_SOURCE.repo}/${PROX_SOURCE.revision}/`;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const gitBlobSchema = z.object({
  type: z.literal("file"),
  path: z.string(),
  oid: z.string().regex(/^[a-f0-9]{40}$/),
  size: z.number().int().positive().max(8 * 1024 * 1024),
});
type GitBlob = z.infer<typeof gitBlobSchema>;
const benchmarkSchema = z.object({
  lm_eval_version: z.literal("0.4.11"),
  config: z.object({
    model: z.literal("vllm"), random_seed: z.literal(0), numpy_seed: z.literal(1234),
    torch_seed: z.literal(1234), fewshot_seed: z.literal(1234),
    gen_kwargs: z.object({ max_gen_toks: z.literal(512) }),
    model_args: z.object({
      pretrained: z.string(), max_model_len: z.literal(8192), dtype: z.literal("bfloat16"),
      revision: z.string().nullable().optional(),
    }),
  }),
  "n-shot": z.record(z.string(), z.number()),
  "n-samples": z.record(z.string(), z.object({ original: z.number().int().positive(), effective: z.number().int().positive() })),
  configs: z.record(z.string(), z.object({
    test_split: z.string().optional(),
    generation_kwargs: z.object({
      until: z.tuple([z.literal("</s>"), z.literal("Q:"), z.literal("Question:"), z.literal("<|im_end|>")]),
      do_sample: z.literal(false), temperature: z.literal(0), max_gen_toks: z.literal(512),
    }),
  }).partial()),
  task_hashes: z.record(z.string(), digest),
});
const projectionSchema = z.object({
  version: z.literal(PROJECTION), publisherRun: z.string(), catalogId: z.string(),
  repoRevision: z.literal(PROX_SOURCE.revision), modelRevision: z.string().nullable(),
  metadata: proxBlobSchema,
  shards: z.array(proxShardSchema).length(PROX_SUBJECTS.length),
});
const cacheSchema = z.object({ payload: projectionSchema, checksum: digest });
const decoder = new TextDecoder("utf-8", { fatal: true });

async function fetchBytes(url: string, limit: number): Promise<Uint8Array> {
  for (let attempt = 0; ; attempt++) {
    try {
      const signal = AbortSignal.timeout(45_000);
      let response = await fetch(url, { redirect: "manual", signal });
      if (response.status === 307 && url.startsWith(`${resolve}/`)) {
        const location = response.headers.get("location");
        await response.body?.cancel();
        if (!location) throw new Error("Published dataset redirect omitted its location.");
        const next = new URL(location, url);
        const expectedPath = blobCachePath + encodeURIComponent(url.slice(resolve.length + 1));
        if (next.origin !== hub || next.pathname !== expectedPath || next.username || next.password) {
          throw new Error("Published dataset redirected outside the pinned Hugging Face file.");
        }
        response = await fetch(next, { redirect: "error", signal });
      }
      if (response.ok) {
        if (!response.body || Number(response.headers.get("content-length")) > limit) throw new Error("Publisher file exceeded its transfer limit.");
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let length = 0;
        try {
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            length += chunk.value.byteLength;
            if (length > limit) throw new Error("Publisher file exceeded its transfer limit.");
            chunks.push(chunk.value);
          }
        } finally {
          await reader.cancel().catch(() => undefined);
        }
        return Buffer.concat(chunks, length);
      }
      if (response.status < 500 && response.status !== 429) throw new Error(`Publisher returned HTTP ${response.status}.`);
      const retryAfter = Number(response.headers.get("retry-after"));
      if (attempt >= 2 || retryAfter > 30) throw new Error(`Publisher returned HTTP ${response.status}.`);
      await new Promise((done) => setTimeout(done, Math.max(1, retryAfter || 1) * 1_000));
    } catch (error) {
      if (attempt >= 2 || !(error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError"))) throw error;
      await new Promise((done) => setTimeout(done, (attempt + 1) * 1_000));
    }
  }
}

async function getBlob(file: GitBlob) {
  const bytes = await fetchBytes(`${resolve}/${file.path}`, file.size);
  // Record the portable content SHA alongside the repository's Git blob OID.
  return { text: decoder.decode(bytes), source: verifyProxBlob(bytes, { path: file.path, oid: file.oid, size: file.size }) };
}

function oneBlob(files: readonly unknown[], test: (path: string) => boolean): GitBlob {
  const candidates = files.filter((entry): entry is { path: string } => Boolean(entry && typeof entry === "object" &&
    "path" in entry && typeof entry.path === "string" && test(entry.path)));
  if (candidates.length !== 1) throw new Error("Expected one pinned artifact for the publisher run.");
  return gitBlobSchema.parse(candidates[0]);
}

async function downloadModel(publisherRun: string, catalogId: string) {
  const folder = `mmlu_prox_en/${publisherRun.replace("/", "__")}`;
  const entries = z.array(z.unknown()).parse(JSON.parse(decoder.decode(await fetchBytes(`${tree}/${folder}`, 256_000))));
  const metadataFile = oneBlob(entries, (path) => path.startsWith(`${folder}/results_`) && path.endsWith(".json"));
  const { text, source: metadata } = await getBlob(metadataFile);
  const run = benchmarkSchema.parse(JSON.parse(text));
  if (run.config.model_args.pretrained !== publisherRun) throw new Error(`Unexpected model identity in ${metadataFile.path}.`);
  const stamp = metadataFile.path.slice(`${folder}/results_`.length, -".json".length);
  if (!/^[\dT.-]+$/.test(stamp)) throw new Error("Unexpected publisher run timestamp.");
  const shards = [];
  for (const subject of PROX_SUBJECTS) {
    const name = `mmlu_prox_en_${subject}`;
    const task = run.configs[name];
    const samples = run["n-samples"][name];
    const taskHash = run.task_hashes[name];
    if (task?.test_split !== "test" || !task.generation_kwargs || !samples || samples.original !== samples.effective ||
        run["n-shot"][name] !== 5 || !taskHash) throw new Error(`Publisher protocol does not match for ${publisherRun}/${subject}.`);
    const file = oneBlob(entries, (path) => path === `${folder}/samples_${name}_${stamp}.jsonl`);
    const blob = await getBlob(file);
    shards.push({ source: blob.source, subject, taskHash, ...projectProxShard(blob.text, subject, samples.effective) });
  }
  return projectionSchema.parse({ version: PROJECTION, publisherRun, catalogId, repoRevision: PROX_SOURCE.revision,
    modelRevision: run.config.model_args.revision ?? null, metadata, shards });
}

async function save(path: string, value: unknown) {
  const temporary = `${path}.${process.pid}.part`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + "\n");
  await rename(temporary, path);
}

async function loadModel(publisherRun: string, catalogId: string, index: number, allowFetch: boolean) {
  const path = join(CACHE, `model-${index}.json`);
  try {
    const { payload, checksum } = cacheSchema.parse(JSON.parse(await readFile(path, "utf8")));
    if (checksum !== sha256(canonicalJson(payload)) || payload.publisherRun !== publisherRun || payload.catalogId !== catalogId) {
      throw new Error(`Cached projection integrity check failed for ${publisherRun}.`);
    }
    return payload;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    if (!allowFetch) throw new Error("Missing publisher projections. Run this command with --fetch to prepare them.");
  }
  const payload = await downloadModel(publisherRun, catalogId);
  await save(path, { payload, checksum: sha256(canonicalJson(payload)) });
  return payload;
}

const allowFetch = process.argv[2] === "--fetch" && process.argv.length === 3;
if (process.argv.length > 2 && !allowFetch) throw new Error("Expected an optional --fetch flag.");
if (allowFetch) await mkdir(CACHE, { recursive: true });
const [snapshot, overlay, ...oldCohorts] = await Promise.all([
  "catalog/snapshot.json", "catalog/research/routing-catalog.json", "training/data/exports/corpus.json",
  "training/data/exports/routerlm-public-development/development.json",
  "training/data/exports/routerlm-local-study/dataset.json",
].map((path) => readFile(path, "utf8")));
const catalog = loadCatalogIndex(snapshot!, overlay!);
const priorPrompts = oldCohorts.flatMap((text) => {
  const file = z.object({ prompts: z.array(z.object({ text: z.string() })).optional(),
    tasks: z.array(z.object({ prompt: z.string() })).optional() }).parse(JSON.parse(text));
  if (file.prompts) return file.prompts.map((row) => row.text);
  if (file.tasks) return file.tasks.map((row) => row.prompt);
  throw new Error("A prior cohort is missing its prompt index.");
});
const models = [];
for (const [index, [publisherRun, catalogId]] of PROX_MODELS.entries()) {
  const activeEndpoints = catalog.getEndpoints(catalogId).filter(({ status }) => status === "active").length;
  if (catalog.getModel(catalogId)?.id !== catalogId || activeEndpoints < 1) throw new Error(`No active canonical catalog entry for ${catalogId}.`);
  models.push({ ...await loadModel(publisherRun, catalogId, index, allowFetch), activeEndpoints });
  console.error(`Verified ${index + 1} of ${PROX_MODELS.length} published model runs.`);
}
for (const [index, subject] of PROX_SUBJECTS.entries()) {
  const shards = models.map(({ shards }) => shards[index]!);
  const first = shards[0]!;
  if (shards.some((shard) => shard.subject !== subject || shard.taskHash !== first.taskHash ||
      canonicalJson(shard.counts) !== canonicalJson(first.counts))) throw new Error(`Published task protocol changed across models for ${subject}.`);
}
const candidates = models.map(({ catalogId }) => catalogId);
const { rows, coverage } = combineProxPanels(models.map(({ catalogId, shards }) => ({ modelId: catalogId, shards })), priorPrompts);
const manifest = {
  version: "routerlm-prox-panel-v1", source: PROX_SOURCE, catalog: catalog.version, exclusionSha256: oldCohorts.map(sha256),
  modelRuns: models.map(({ shards, ...model }) => ({ ...model, shards: shards.map(({ rows, ...file }) => ({ ...file, projected: rows.length })) })),
  coverage, datasetSha256: sha256(canonicalJson(rows)),
  releaseTrainingEligible: 0,
};
const evaluation = evaluateProxPanel(rows, candidates);
await mkdir(OUT, { recursive: true });
await save(join(OUT, "panel.json"), { manifest, rows });
await save(join(OUT, "report.json"), { manifest, ...evaluation });
console.log(JSON.stringify({
  coverage, splits: evaluation.counts, releaseTrainingEligible: manifest.releaseTrainingEligible,
  topOne: Object.fromEntries(Object.entries(evaluation.development.baselines).map(([id, row]) => [id, row.top1.meanScore])),
  atThree: evaluation.heldOutPassAtThree, oracle: evaluation.development.oracle.meanScore,
}, null, 2));
