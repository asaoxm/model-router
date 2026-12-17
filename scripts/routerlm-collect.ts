import { mkdir, open, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { canonicalJson } from "../server/core/rng";
import {
  collectionAssignment, collectionShardCount, collectionWorkerSchema, createCollectionJob,
  isRepeatLimitNoAnswer, mergeScoreShard, parseCollectionJob, parseScoreShard, scoreCollectionAnswer,
  type CollectionJob, type ScoreShard,
} from "../training/towers/local-collection";
import { collectionSample, COLLECTION_SAMPLE_PROVENANCE } from "../training/towers/collection-sample";
import { PANEL_TAGS } from "../training/towers/panel-policies";
import { discoverPreviewOllama } from "../training/towers/preview-ollama-roster";

const LOCAL_ORIGIN = "http://127.0.0.1:11434";
const MAX_GENERATION_MS = 45_000;
const priorCapture = z.object({
  ollamaVersion: z.string(), models: z.array(z.object({
    name: z.string(), digest: z.string().regex(/^[a-f0-9]{64}$/),
  })).length(PANEL_TAGS.length),
});
const replySchema = z.object({ model: z.string(), done: z.literal(true), message: z.object({ content: z.string() }) });
const command = process.argv[2] ?? "help";
const { values } = parseArgs({
  args: process.argv.slice(3),
  options: {
    job: { type: "string" }, dataset: { type: "string" }, "prior-capture": { type: "string" },
    "tasks-per-shard": { type: "string" }, shards: { type: "string" }, "all-shards": { type: "boolean" }, worker: { type: "string" },
    "max-seconds": { type: "string" }, "max-cells": { type: "string" }, from: { type: "string" },
  },
});
const jobDir = resolve(values.job ?? "training/data/exports/routerlm-collection");
const jobFile = join(jobDir, "manifest.json");
const scoresDir = join(jobDir, "scores");

function integer(value: string | undefined, fallback: number, label: string, max: number): number {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < 1 || number > max) {
    throw new Error(`${label} must be between 1 and ${max}.`);
  }
  return number;
}

function selectedShards(value: string | undefined, count: number): number[] {
  if (!value) throw new Error("Pass --all-shards or --shards with assigned numbers, for example 0-3 or 0,2,4.");
  const selected = new Set<number>();
  for (const token of value.split(",")) {
    const range = /^(\d+)(?:-(\d+))?$/.exec(token.trim());
    if (!range) throw new Error("Invalid shard range.");
    const from = Number(range[1]);
    const through = Number(range[2] ?? range[1]);
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(through) || from > through || through >= count) {
      throw new Error("A requested shard is outside this job.");
    }
    for (let id = from; id <= through; id++) selected.add(id);
  }
  return [...selected].sort((left, right) => left - right);
}

function* allShards(count: number) {
  for (let id = 0; id < count; id++) yield id;
}

async function readJson(file: string): Promise<unknown> {
  const text = await readFile(file, "utf8");
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("A collection JSON file is malformed.");
  }
}

async function atomicSave(path: string, value: unknown) {
  const part = `${path}.${process.pid}.part`;
  await writeFile(part, JSON.stringify(value, null, 2) + "\n");
  await rename(part, path);
}

async function anyScoreFiles(dir: string, required = false): Promise<number[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).flatMap((entry) => {
      const filename = /^shard-(\d{6,7})\.json$/.exec(entry.name);
      const id = Number(filename?.[1]);
      return entry.isFile() && filename?.[1] === String(id).padStart(6, "0") ? [id] : [];
    }).sort((left, right) => left - right);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      if (required) throw new Error("The supplied worker scores directory does not exist.");
      return [];
    }
    throw error;
  }
}

const scorePath = (directory: string, id: number) => join(directory, `shard-${String(id).padStart(6, "0")}.json`);
async function readShard(job: CollectionJob, dir: string, id: number): Promise<ScoreShard> {
  try {
    return parseScoreShard(await readJson(scorePath(dir, id)), job, id);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { jobSha256: job.jobSha256, id, model: collectionAssignment(job, id).model, cells: [] };
  }
}

async function withCollectionLock<T>(work: () => Promise<T>): Promise<T> {
  const lockPath = join(jobDir, "collection.lock");
  const lock = await open(lockPath, "wx");
  try {
    await lock.writeFile(String(process.pid));
    return await work();
  } finally {
    await lock.close();
    await unlink(lockPath);
  }
}

async function init() {
  const prior = priorCapture.parse(await readJson(values["prior-capture"] ?? "training/data/exports/routerlm-local-study/outcomes.json"));
  if (prior.models.some(({ name }, index) => name !== PANEL_TAGS[index])) throw new Error("The source roster differs from the eight measured builds.");
  const supplied = values.dataset ? await readJson(values.dataset) : {
    source: { ...COLLECTION_SAMPLE_PROVENANCE, version: String(COLLECTION_SAMPLE_PROVENANCE.version) }, tasks: collectionSample,
  };
  const job = createCollectionJob({
    dataset: supplied, roster: prior.models.map(({ name: tag, digest }) => ({ tag, digest })), ollamaVersion: prior.ollamaVersion,
    tasksPerShard: integer(values["tasks-per-shard"], 64, "Task count per shard", 256),
  });
  await mkdir(jobDir, { recursive: true });
  await withCollectionLock(async () => {
    try {
      const existing = parseCollectionJob(await readJson(jobFile));
      if (existing.jobSha256 !== job.jobSha256) throw new Error("A different job already uses that directory.");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await atomicSave(jobFile, job);
    }
  });
  return summary(job);
}

async function summary(job: CollectionJob) {
  const perTask = new Map<string, number>();
  const progress = job.roster.map(({ tag }) => ({ tag, scores: 0, passes: 0, generationMs: 0 }));
  const byTag = new Map(progress.map((row) => [row.tag, row]));
  const workerCounts: Record<string, number> = Object.create(null);
  let completeShards = 0;
  for (const id of await anyScoreFiles(scoresDir)) {
    const { model, tasks } = collectionAssignment(job, id);
    const shard = await readShard(job, scoresDir, id);
    if (shard.cells.length === tasks.length) completeShards++;
    const modelRow = byTag.get(model.tag)!;
    for (const cell of shard.cells) {
      modelRow.scores++;
      modelRow.passes += cell.score;
      modelRow.generationMs += cell.elapsedMs;
      perTask.set(cell.taskId, (perTask.get(cell.taskId) ?? 0) + 1);
      workerCounts[cell.worker] = (workerCounts[cell.worker] ?? 0) + 1;
    }
  }
  return {
    jobSha256: job.jobSha256, tasks: job.dataset.tasks.length, models: job.roster.length,
    completePrompts: [...perTask.values()].filter((count) => count === job.roster.length).length,
    capturedCells: progress.reduce((sum, row) => sum + row.scores, 0),
    expectedCells: job.dataset.tasks.length * job.roster.length,
    completeShards, totalShards: collectionShardCount(job), workers: workerCounts, modelProgress: progress,
  };
}

async function run(job: CollectionJob) {
  if (values["all-shards"] && values.shards !== undefined) {
    throw new Error("Use only one of --all-shards and --shards.");
  }
  const count = collectionShardCount(job);
  const ids = values["all-shards"] ? null : selectedShards(values.shards, count);
  const shardsPerModel = count / job.roster.length;
  const selectedModels = ids === null ? job.roster : job.roster.filter((_, index) =>
    ids.some((id) => Math.floor(id / shardsPerModel) === index));
  const worker = collectionWorkerSchema.parse(values.worker ?? "local");
  const maxCells = integer(values["max-cells"], 512, "Cell limit", 100_000);
  const seconds = integer(values["max-seconds"], 600, "Time limit in seconds", 43_200);
  const deadline = performance.now() + seconds * 1_000;
  await mkdir(scoresDir, { recursive: true });
  const captured = await withCollectionLock(async () => {
    const installed = new Map((await discoverPreviewOllama()).map(({ tag, digest }) => [tag as string, digest]));
    const versionResponse = await fetch(`${LOCAL_ORIGIN}/api/version`, { redirect: "error", signal: AbortSignal.timeout(3_000) });
    if (!versionResponse.ok || z.object({ version: z.string() }).parse(await versionResponse.json()).version !== job.ollamaVersion ||
        selectedModels.some(({ tag, digest }) => installed.get(tag) !== digest)) {
      throw new Error("The local Ollama version or an assigned model digest does not match the job.");
    }
    let captured = 0;
    for (const id of ids ?? allShards(count)) {
      if (captured >= maxCells || performance.now() >= deadline) return captured;
      const assignment = collectionAssignment(job, id);
      const shard = await readShard(job, scoresDir, id);
      const done = new Set(shard.cells.map(({ taskId }) => taskId));
      for (const task of assignment.tasks) {
        if (done.has(task.id)) continue;
        const remaining = Math.floor(deadline - performance.now());
        if (captured >= maxCells || remaining <= 0) return captured;
        const start = performance.now();
        const signal = AbortSignal.timeout(Math.min(MAX_GENERATION_MS, remaining));
        let value: unknown;
        try {
          const response = await fetch(`${LOCAL_ORIGIN}/api/chat`, {
            method: "POST", redirect: "error", signal,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ model: assignment.model.tag, messages: [{ role: "user", content: task.prompt }],
              stream: false, think: false, keep_alive: "60s", options: job.options }),
          });
        if (!response.ok) {
          const failure = await response.text();
          if (!isRepeatLimitNoAnswer(response.status, failure)) {
            throw new Error(`Local generation returned HTTP ${response.status}; the cell remains pending.`);
          }
          shard.cells.push({ taskId: task.id, score: 0, worker, elapsedMs: performance.now() - start });
          await atomicSave(scorePath(scoresDir, id), shard);
          captured++;
          continue;
        }
          value = await response.json();
        } catch (error) {
          if (remaining <= MAX_GENERATION_MS && signal.aborted) return captured;
          throw error;
        }
        const raw = replySchema.parse(value);
        if (raw.model !== assignment.model.tag) throw new Error("Ollama returned an unexpected model; the cell remains pending.");
        shard.cells.push({ taskId: task.id, score: scoreCollectionAnswer(task, raw.message.content), worker, elapsedMs: performance.now() - start });
        await atomicSave(scorePath(scoresDir, id), shard);
        captured++;
      }
    }
    return captured;
  });
  return { captured, ...await summary(job) };
}

async function merge(job: CollectionJob) {
  if (!values.from) throw new Error("Pass --from with the source worker's scores directory.");
  const source = resolve(values.from);
  if (source === scoresDir) throw new Error("Choose a different worker's scores directory.");
  await mkdir(scoresDir, { recursive: true });
  const applied = await withCollectionLock(async () => {
    const updates = [];
    for (const id of await anyScoreFiles(source, true)) {
      const existing = await readShard(job, scoresDir, id);
      const incoming = parseScoreShard(await readJson(scorePath(source, id)), job, id);
      const merged = mergeScoreShard(job, id, existing, incoming);
      if (canonicalJson(merged) !== canonicalJson(existing)) {
        updates.push({ id, merged, added: merged.cells.length - existing.cells.length });
      }
    }
    for (const { id, merged } of updates) await atomicSave(scorePath(scoresDir, id), merged);
    return updates.reduce((sum, update) => sum + update.added, 0);
  });
  return { importedCells: applied, ...await summary(job) };
}

async function main() {
  if (command === "help" || command === "--help") {
    console.log("Usage: pnpm routerlm:collect <init|status|run|merge> [--job folder]. Run requires --all-shards or --shards. Merge requires --from.");
    return;
  }
  const result = await (async () => {
    if (command === "init") return init();
    const job = parseCollectionJob(await readJson(jobFile));
    switch (command) {
      case "status": return summary(job);
      case "run": return run(job);
      case "merge": return merge(job);
      default: throw new Error("Unknown collection command. Run routerlm:collect --help.");
    }
  })();
  console.log(JSON.stringify(result, null, 2));
}

await main().catch((error: unknown) => {
  console.error(error instanceof z.ZodError ? "Collection input did not match the frozen schema." :
    error instanceof Error ? error.message : "Collection failed.");
  process.exitCode = 1;
});
