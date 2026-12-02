import { lstat, readFile, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { CatalogIndex } from "../server/catalog/index";
import { parseCatalogSnapshot } from "../server/catalog/load";
import type { CatalogSnapshot, Provider, Quantization } from "../server/catalog/schema";
import { canonicalJson } from "../server/core/rng";
import { sha256 } from "../training/data/curation";
import { COLLECTION_OPTIONS, parseCollectionJob } from "../training/towers/local-collection";
import { LOCAL_STUDY_DIRECTORY } from "../training/towers/local-study-data";
import { PANEL_TAGS, PANEL_TIERS } from "../training/towers/panel-policies";

const CHECKPOINTS = {
  "qwen3.5:2b": { id: "alibaba/qwen3.5-2b", family: "qwen", publisher: "https://huggingface.co/Qwen/Qwen3.5-2B" },
  "qwen3.5:0.8b": { id: "alibaba/qwen3.5-0.8b", family: "qwen", publisher: "https://huggingface.co/Qwen/Qwen3.5-0.8B" },
  "granite4:350m": { id: "ibm-granite/granite-4.0-350m", family: "granite", publisher: "https://huggingface.co/ibm-granite/granite-4.0-350m" },
  "qwen3.5:4b-q4_K_M": { id: "alibaba/qwen3.5-4b", family: "qwen", publisher: "https://huggingface.co/Qwen/Qwen3.5-4B" },
  "phi4-mini:3.8b": { id: "microsoft/phi-4-mini", family: "phi", publisher: "https://huggingface.co/microsoft/Phi-4-mini-instruct" },
  "ministral-3:3b": { id: "mistral/ministral-3-3b-instruct-2512", family: "ministral", publisher: "https://huggingface.co/mistralai/Ministral-3-3B-Instruct-2512-GGUF" },
  "qwen2.5-coder:7b": { id: "alibaba/qwen2.5-coder-7b-instruct", family: "qwen", publisher: "https://huggingface.co/Qwen/Qwen2.5-Coder-7B-Instruct" },
  "mistral:7b-instruct-v0.3-q4_K_M": { id: "mistral/mistral-7b-instruct-v0.3", family: "mistral", publisher: "https://huggingface.co/mistralai/Mistral-7B-Instruct-v0.3" },
} as const satisfies Record<keyof typeof PANEL_TIERS, { id: string; family: string; publisher: string }>;

const MEASURED_ON = Date.UTC(2026, 10, 30);
const MEASURED_ROSTER_SHA256 = "499bf8339e76773086e0122516365a85c3221a97edf2fdb3a99c7ab2cbbab645";
const QUANTIZATION = { BF16: "bf16", Q8_0: "int8", Q4_K_M: "int4" } as const satisfies Record<string, Quantization>;
const measurement = z.object({
  ollamaVersion: z.literal("0.40.18"),
  generation: z.object({
    temperature: z.literal(COLLECTION_OPTIONS.temperature), num_ctx: z.literal(COLLECTION_OPTIONS.num_ctx),
    num_predict: z.literal(COLLECTION_OPTIONS.num_predict), seed: z.literal(COLLECTION_OPTIONS.seed),
  }).strict(),
  models: z.array(z.object({
    name: z.enum(Object.keys(CHECKPOINTS) as [keyof typeof CHECKPOINTS, ...(keyof typeof CHECKPOINTS)[]]),
    digest: z.string().regex(/^[0-9a-f]{64}$/),
    details: z.object({ context_length: z.number().int().positive(), quantization_level: z.enum(["BF16", "Q8_0", "Q4_K_M"]) }).strict(),
    capabilities: z.array(z.enum(["completion", "vision", "tools", "thinking", "insert"])).min(1),
  }).strict()).length(PANEL_TAGS.length),
});

const provider: Provider = {
  id: "ollama-eval", name: "Pinned local Ollama evaluation", kind: "local", baseUrl: "http://127.0.0.1:11434/v1",
  auth: { scheme: "none", envVar: null }, dataPolicy: { trainsOnData: false, retention: "unknown", zdr: false }, quirks: {},
};

const serialize = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

function json(text: string, label: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label} is not valid JSON.`);
  }
}

async function alreadyWritten(path: string, contents: string) {
  try {
    if (!(await lstat(path)).isFile() || (await readFile(path, "utf8")) !== contents) {
      throw new Error(`Refusing to replace an existing artifact at ${path}.`);
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function writeNew(path: string, contents: string) {
  if (await alreadyWritten(path, contents)) return;
  try {
    await writeFile(path, contents, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !await alreadyWritten(path, contents)) throw error;
  }
}

async function main() {
  const { values } = parseArgs({ options: { job: { type: "string" }, help: { type: "boolean" } } });
  if (values.help || !values.job) {
    console.log("Usage: pnpm exec tsx scripts/routerlm-local-builds.ts --job <collection folder under training/data/exports>");
    if (!values.help) process.exitCode = 2;
    return;
  }
  const [exportRoot, jobPath] = await Promise.all([
    realpath("training/data/exports"), realpath(resolve(values.job)),
  ]);
  const subpath = relative(exportRoot, jobPath);
  if (!subpath || subpath === ".." || subpath.startsWith(`..${sep}`) || isAbsolute(subpath)) {
    throw new Error("Use a collection job under training/data/exports.");
  }
  const [jobText, captureText] = await Promise.all([
    readFile(join(jobPath, "manifest.json"), "utf8"), readFile(join(LOCAL_STUDY_DIRECTORY, "outcomes.json"), "utf8"),
  ]);
  const job = parseCollectionJob(json(jobText, "The collection manifest"));
  const capture = measurement.parse(json(captureText, "The measured local-study roster"));
  const rosterSha256 = sha256(canonicalJson(capture));
  if (rosterSha256 !== MEASURED_ROSTER_SHA256 || capture.ollamaVersion !== job.ollamaVersion ||
      job.roster.length !== PANEL_TAGS.length || job.roster.some(({ tag, digest }, index) =>
        tag !== PANEL_TAGS[index] || tag !== capture.models[index]?.name || digest !== capture.models[index]?.digest)) {
    throw new Error("The collection manifest must match all eight measured Ollama builds in their frozen order.");
  }
  const builds = capture.models.map(({ name, digest, details, capabilities }) => ({
    ...CHECKPOINTS[name], ollamaTag: name, ollamaManifestSha256: digest, sizeClass: PANEL_TIERS[name],
    quantization: details.quantization_level, advertisedContextTokens: details.context_length, reportedCapabilities: capabilities,
    registry: `https://ollama.com/library/${name}`,
  }));
  const scope = { input: ["text" as const], output: ["text" as const] };
  const snapshot: CatalogSnapshot = {
    version: `routerlm-local-ollama-evaluation-v1-${rosterSha256.slice(0, 12)}`, generatedAt: MEASURED_ON,
    source: {
      name: "Frozen local Ollama measurements", url: "https://docs.ollama.com/api/tags",
      license: "Local metadata. Weight terms are model-specific.", attribution: "Ollama and the listed checkpoint publishers",
    },
    counts: { providers: 1, models: builds.length, endpoints: builds.length }, providers: [provider],
    models: builds.map(({ id, family, sizeClass, ollamaTag }) => ({
      id, author: id.split("/")[0]!, name: ollamaTag, family, sizeClass, aliases: [],
      modalities: scope, contextLength: job.options.num_ctx,
    })),
    endpoints: builds.map(({ id, ollamaTag, quantization }) => ({
      id: `${provider.id}:${id}`, modelId: id, providerId: provider.id, upstreamModelId: ollamaTag,
      contextLength: job.options.num_ctx, maxCompletionTokens: job.options.num_predict,
      pricing: { promptPico: 0, completionPico: 0 }, quantization: QUANTIZATION[quantization],
      inputModalities: scope.input, supportedParameters: [], status: "active", local: true,
      source: { name: "local-study capture", fetchedAt: new Date(MEASURED_ON).toISOString(), confidence: "high" },
    })),
  };
  const snapshotText = serialize(snapshot);
  const index = CatalogIndex.fromSnapshot(parseCatalogSnapshot(snapshotText));
  if (index.listModels().length !== builds.length || builds.some(({ id, ollamaTag }) =>
    index.getEndpoints(id).length !== 1 || index.cheapestEndpoint(id)?.upstreamModelId !== ollamaTag)) {
    throw new Error("The evaluation snapshot must have one exact local endpoint per checkpoint.");
  }
  const snapshotFile = "evaluation-snapshot.json";
  const data = {
    version: "routerlm-local-builds-v1", use: "offline-evaluation", jobSha256: job.jobSha256,
    datasetSha256: job.datasetSha256, captureSha256: sha256(captureText), rosterSha256,
    snapshotFile, snapshotSha256: sha256(snapshotText), ollamaVersion: job.ollamaVersion,
    scorer: job.scorer, generation: job.options, measuredInput: scope.input, builds,
  };
  const identitySha256 = sha256(canonicalJson(data));
  const artifacts = [
    [join(jobPath, snapshotFile), snapshotText],
    [join(jobPath, "local-builds.json"), serialize({ ...data, identitySha256 })],
  ] as const;
  for (const [path, contents] of artifacts) await alreadyWritten(path, contents);
  for (const [path, contents] of artifacts) await writeNew(path, contents);
  console.log(JSON.stringify({ jobSha256: job.jobSha256, modelCount: builds.length, snapshotSha256: data.snapshotSha256,
    identitySha256, files: artifacts.map(([path]) => path) }, null, 2));
}

await main().catch((error: unknown) => {
  console.error(error instanceof z.ZodError ? "A local-build input does not match its expected schema." :
    error instanceof Error ? error.message : "Unable to export local model identities.");
  process.exitCode = 1;
});
