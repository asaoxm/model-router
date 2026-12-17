import { z } from "zod";
import { canonicalJson } from "../../server/core/rng";
import { estimateTokens } from "../../server/router/classify";
import { scrubPrompt, sha256 } from "../data/curation";
import { PILOT_CATEGORIES, scorePilotAnswer } from "./pilot-tasks";
import { normalizeSpan } from "./public-development";

export const COLLECTION_VERSION = "routerlm-collection-v2";
const LEGACY_COLLECTION_VERSION = "routerlm-collection-v1";
export const COLLECTION_OPTIONS = { temperature: 0, num_ctx: 1_024, num_predict: 160, seed: 20261129 } as const;
const MAX_TASKS = 100_000;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const label = z.string().trim().min(1).max(200);
const taskSchema = z.object({
  id: label, family: label, category: z.enum(PILOT_CATEGORIES),
  split: z.enum(["train", "development", "test"]),
  difficulty: z.enum(["easy", "medium", "hard"]),
  outputFormat: z.enum(["plain", "json", "number"]),
  prompt: z.string().min(1).max(4_000),
  scorer: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("exact"), expected: z.string().min(1).max(4_000) }).strict(),
    z.object({ kind: z.literal("numeric"), expected: z.number() }).strict(),
    z.object({ kind: z.literal("json"), expected: z.json() }).strict(),
    z.object({ kind: z.literal("contains"), required: z.array(z.string().min(1)).min(1).max(24),
      forbidden: z.string(), maxWords: z.number().int().positive().max(512) }).strict(),
    z.object({ kind: z.literal("span"), expected: z.array(z.string().min(1).max(4_000)).min(1).max(32) }).strict(),
  ]),
}).strict();
const identity = z.object({ tag: label, digest }).strict();
const rosterSchema = z.array(identity).min(1).max(16);
const sourceInput = z.object({ id: label, version: label, sha256: digest, license: label, attribution: label }).strict();
export const collectionDatasetSchema = z.object({
  source: z.object({ id: label, version: label, license: label, attribution: label, use: z.literal("diagnostic"),
    inputs: z.array(sourceInput).min(1).max(16).optional() }).strict(),
  tasks: z.array(taskSchema).min(1).max(MAX_TASKS),
}).strict();
type CollectionTask = z.infer<typeof taskSchema>;
type CollectionDataset = z.infer<typeof collectionDatasetSchema>;
const parameters = z.object({ temperature: z.literal(0), num_ctx: z.literal(1_024), num_predict: z.literal(160), seed: z.literal(20261129) });
const bodySchema = z.object({
  version: z.union([z.literal(LEGACY_COLLECTION_VERSION), z.literal(COLLECTION_VERSION)]),
  scorer: z.enum(["pilot-answer-v1", "objective-answer-v1", "pilot-answer-v2", "objective-answer-v2"]),
  dataset: collectionDatasetSchema, datasetSha256: digest,
  ollamaVersion: label, options: parameters, roster: rosterSchema,
  tasksPerShard: z.number().int().min(1).max(256),
}).strict();
const jobSchema = bodySchema.extend({ jobSha256: digest }).strict();
export type CollectionJob = z.infer<typeof jobSchema>;
export const collectionWorkerSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
const cellSchema = z.object({
  taskId: label, score: z.union([z.literal(0), z.literal(1)]),
  worker: collectionWorkerSchema, elapsedMs: z.number().nonnegative(),
}).strict();
export type CollectionCell = z.infer<typeof cellSchema>;
const shardSchema = z.object({
  jobSha256: digest, id: z.number().int().nonnegative(), model: identity, cells: z.array(cellSchema).max(256),
}).strict();
export type ScoreShard = z.infer<typeof shardSchema>;

function scorerVersion(dataset: CollectionDataset, version: typeof COLLECTION_VERSION | typeof LEGACY_COLLECTION_VERSION) {
  const base = dataset.tasks.some(({ scorer }) => scorer.kind === "span") ? "objective-answer" : "pilot-answer";
  return `${base}-${version.slice(-2)}` as "pilot-answer-v1" | "objective-answer-v1" | "pilot-answer-v2" | "objective-answer-v2";
}

export function scoreCollectionAnswer(task: CollectionTask, answer: string): 0 | 1 {
  const { scorer, ...metadata } = task;
  if (scorer.kind !== "span") return scorePilotAnswer({ ...metadata, scorer }, answer);
  const normalized = normalizeSpan(answer);
  return normalized && scorer.expected.some((expected) => normalizeSpan(expected) === normalized) ? 1 : 0;
}

/** A greedy local decode that reaches Ollama's repeat guard supplied no answer to score. */
export function isRepeatLimitNoAnswer(status: number, body: string): boolean {
  if (status !== 500) return false;
  try {
    return z.object({ error: z.string() }).parse(JSON.parse(body)).error === "prediction aborted, token repeat limit reached";
  } catch {
    return false;
  }
}

function validateCollectionJob(job: CollectionJob): CollectionJob {
  const { jobSha256, ...body } = job;
  if (jobSha256 !== sha256(canonicalJson(body)) || job.datasetSha256 !== sha256(canonicalJson(job.dataset))) {
    throw new Error("Collection job or dataset checksum does not match.");
  }
  if (job.scorer !== scorerVersion(job.dataset, job.version)) throw new Error("Collection scorer version does not match the tasks.");
  if (new Set(job.roster.map(({ tag }) => tag)).size !== job.roster.length ||
      new Set(job.roster.map((model) => model.digest)).size !== job.roster.length) {
    throw new Error("Collection requires distinct model tags and builds.");
  }
  const ids = new Set<string>();
  const normalized = new Set<string>();
  const families = new Map<string, string>();
  for (const task of job.dataset.tasks) {
    const text = task.prompt.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
    const previousSplit = families.get(task.family);
    const expectedFormat = task.scorer.kind === "json" ? "json" : task.scorer.kind === "numeric" ? "number" : "plain";
    if (!text || ids.has(task.id) || normalized.has(text) || (previousSplit && previousSplit !== task.split) ||
        task.outputFormat !== expectedFormat || task.split === "test" || scrubPrompt(task.prompt).changed ||
        estimateTokens(task.prompt) + job.options.num_predict + 64 > job.options.num_ctx) {
      throw new Error("Collection tasks contain duplicate, held-out, private, or incompatible input.");
    }
    ids.add(task.id);
    normalized.add(text);
    families.set(task.family, task.split);
  }
  return job;
}

export function createCollectionJob(input: {
  dataset: unknown;
  roster: readonly { tag: string; digest: string }[];
  ollamaVersion: string;
  tasksPerShard: number;
}): CollectionJob {
  const dataset = collectionDatasetSchema.parse(input.dataset);
  const body = bodySchema.parse({
    ...input, version: COLLECTION_VERSION, scorer: scorerVersion(dataset, COLLECTION_VERSION), options: COLLECTION_OPTIONS,
    dataset, datasetSha256: sha256(canonicalJson(dataset)),
  });
  return validateCollectionJob({ ...body, jobSha256: sha256(canonicalJson(body)) });
}

export function parseCollectionJob(input: unknown): CollectionJob {
  return validateCollectionJob(jobSchema.parse(input));
}

function shardsPerModel(job: CollectionJob): number {
  return Math.ceil(job.dataset.tasks.length / job.tasksPerShard);
}

export function collectionShardCount(job: CollectionJob): number {
  return shardsPerModel(job) * job.roster.length;
}

export function collectionAssignment(job: CollectionJob, id: number) {
  const perModel = shardsPerModel(job);
  if (!Number.isSafeInteger(id) || id < 0 || id >= collectionShardCount(job)) {
    throw new Error("Shard number is outside the frozen assignment.");
  }
  const start = (id % perModel) * job.tasksPerShard;
  return { model: job.roster[Math.floor(id / perModel)]!, tasks: job.dataset.tasks.slice(start, start + job.tasksPerShard) };
}

export function parseScoreShard(input: unknown, job: CollectionJob, id: number): ScoreShard {
  const shard = shardSchema.parse(input);
  const assignment = collectionAssignment(job, id);
  if (shard.jobSha256 !== job.jobSha256 || shard.id !== id ||
      shard.model.tag !== assignment.model.tag || shard.model.digest !== assignment.model.digest) {
    throw new Error("Score shard does not match the job, assignment, or model digest.");
  }
  const taskIds = new Set(assignment.tasks.map((task) => task.id));
  for (const { taskId } of shard.cells) {
    if (!taskIds.delete(taskId)) throw new Error("Score shard contains a duplicate or unassigned cell.");
  }
  return shard;
}

export function mergeScoreShard(job: CollectionJob, id: number, existing: ScoreShard, incoming: ScoreShard) {
  const kept = parseScoreShard(existing, job, id);
  const received = parseScoreShard(incoming, job, id);
  const cells = new Map(kept.cells.map((cell) => [cell.taskId, cell]));
  for (const value of received.cells) {
    const prior = cells.get(value.taskId);
    if (prior && prior.score !== value.score) throw new Error(`Conflicting score in shard ${id}; existing data preserved.`);
    if (!prior) cells.set(value.taskId, value);
  }
  return { ...kept, cells: collectionAssignment(job, id).tasks.flatMap(({ id }) => cells.get(id) ?? []) };
}
