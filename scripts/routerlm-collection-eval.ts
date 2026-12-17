import { readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { canonicalJson, createRng, hashString } from "../server/core/rng";
import { sha256 } from "../training/data/curation";
import { summarizeEvaluation, type EvaluationRow } from "../training/eval/metrics";
import { fitLearnedBaselines, type LearnedBaselineQuery } from "../training/towers/learned-baselines";
import {
  collectionAssignment, collectionShardCount, parseCollectionJob, parseScoreShard, type CollectionJob,
} from "../training/towers/local-collection";
import { createLocalPanelPlanner } from "../training/towers/panel-policies";

const priorSchema = z.object({
  ollamaVersion: z.string(),
  models: z.array(z.object({
    name: z.string(), digest: z.string().regex(/^[a-f0-9]{64}$/),
    details: z.object({ context_length: z.number().int().positive() }),
    capabilities: z.array(z.string()).optional(),
  })),
});
const fixedNames = ["static-rules", "static-smart", "seeded-random"] as const;
const learnedNames = ["train-best-fixed", "category-specialist", "hashed-logistic"] as const;

async function readScores(job: CollectionJob, scoresDir: string) {
  const scores = new Map(job.dataset.tasks.map(({ id }) => [id, Object.create(null) as Record<string, number>]));
  const shardChecksums: string[] = [];
  const shards = collectionShardCount(job);
  for (let id = 0; id < shards; id++) {
    const path = join(scoresDir, `shard-${String(id).padStart(6, "0")}.json`);
    const bytes = await readFile(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") throw new Error(`Missing score shard ${id}; finish collection before evaluating.`);
      throw error;
    });
    const shard = parseScoreShard(JSON.parse(bytes.toString("utf8")), job, id);
    if (shard.cells.length !== collectionAssignment(job, id).tasks.length) {
      throw new Error(`Score shard ${id} is incomplete; finish collection before evaluating.`);
    }
    for (const { taskId, score } of shard.cells) scores.get(taskId)![shard.model.tag] = score;
    shardChecksums.push(sha256(bytes));
  }
  return { scores, scoresSha256: sha256(canonicalJson(shardChecksums)), shards };
}

async function readPanel(job: CollectionJob, path: string) {
  const bytes = await readFile(path);
  const prior = priorSchema.parse(JSON.parse(bytes.toString("utf8")));
  if (prior.ollamaVersion !== job.ollamaVersion || prior.models.length !== job.roster.length ||
      prior.models.some(({ name, digest }, i) => name !== job.roster[i]!.tag || digest !== job.roster[i]!.digest)) {
    throw new Error("The prior capture's runtime or model roster does not match the frozen collection job.");
  }
  return { planner: createLocalPanelPlanner(prior.models, job.options.seed), priorCaptureSha256: sha256(bytes) };
}

type Task = CollectionJob["dataset"]["tasks"][number];

function query({ id, family, category, prompt }: Task): LearnedBaselineQuery {
  return { id, cluster: family, category, prompt };
}

async function main() {
  const { values } = parseArgs({
    options: { job: { type: "string" }, "prior-capture": { type: "string" }, help: { type: "boolean" } },
  });
  if (values.help) {
    console.log("Usage: routerlm-collection-eval [--job folder] [--prior-capture file]");
    return;
  }
  const dir = resolve(values.job ?? "training/data/exports/routerlm-collection");
  const manifest = await readFile(join(dir, "manifest.json"), "utf8");
  const job = parseCollectionJob(JSON.parse(manifest));
  const training = job.dataset.tasks.filter(({ split }) => split === "train");
  const development = job.dataset.tasks.filter(({ split }) => split === "development");
  if (development.length === 0) throw new Error("Evaluation requires a held-out development split.");
  const { planner, priorCaptureSha256 } = await readPanel(job,
    values["prior-capture"] ?? "training/data/exports/routerlm-local-study/outcomes.json");
  const { scores, scoresSha256, shards } = await readScores(job, join(dir, "scores"));
  const fit = training.length > 0 ? fitLearnedBaselines(training.map((task) => ({
    ...query(task), split: "train", scores: scores.get(task.id)!,
  }))) : null;
  const baselines = fit ? [...fixedNames, ...learnedNames] : fixedNames;
  const tags = job.roster.map(({ tag }) => tag);
  const { seed, num_predict: maxTokens } = job.options;
  const rows: EvaluationRow[] = development.map((task) => {
    const learned = fit?.rank(query(task), tags);
    const random = createRng(Number.parseInt(hashString(`${seed}:${task.id}`), 16));
    return {
      promptHash: sha256(task.id), cluster: task.family, eligible: tags, scores: scores.get(task.id)!,
      picks: {
        "static-rules": planner(task.prompt, maxTokens, "router/rules"),
        "static-smart": planner(task.prompt, maxTokens, "router/smart"),
        "seeded-random": random.shuffle(tags),
        ...(learned ? {
          "train-best-fixed": learned.fixed, "category-specialist": learned.specialist, "hashed-logistic": learned.logistic,
        } : {}),
      },
      strata: { category: task.category },
    };
  });
  const bootstrapIterations = 2_000;
  const evaluation = summarizeEvaluation(rows, baselines, { seed, bootstrapIterations, comparisonBaselines: baselines });
  const heldOutPassAtThree = Object.fromEntries(baselines.map((name) => [name, rows.filter(({ picks, scores }) =>
    picks[name]?.slice(0, 3).some((tag) => scores[tag] === 1)).length]));
  const report = {
    version: "routerlm-collection-evaluation-v1", use: "diagnostic", jobSha256: job.jobSha256,
    datasetSha256: job.datasetSha256, scoresSha256, priorCaptureSha256, scorer: job.scorer,
    roster: job.roster, ollamaVersion: job.ollamaVersion, generation: job.options,
    measuredScores: job.dataset.tasks.length * tags.length, shards,
    trainingPrompts: training.length, heldOutPrompts: development.length,
    learnedBaselines: fit ? "fit-on-training-split" : "no-training-split",
    baselineInputs: { "category-specialist": "dataset-category" },
    bootstrapIterations, heldOutPassAtThree, evaluation,
  };
  const destination = join(dir, "evaluation.json");
  const temporary = `${destination}.${process.pid}.part`;
  await writeFile(temporary, JSON.stringify(report, null, 2) + "\n");
  await rename(temporary, destination);
  console.log(JSON.stringify({
    report: destination, trainingPrompts: training.length, heldOutPrompts: development.length,
    measuredScores: report.measuredScores, learnedBaselines: report.learnedBaselines,
    top1: Object.fromEntries(Object.entries(evaluation.baselines).map(([id, { top1 }]) => [id, top1.meanScore])),
    observedOracleTop1: evaluation.oracle.meanScore,
  }, null, 2));
}

await main().catch((error: unknown) => {
  console.error(error instanceof z.ZodError ? "Evaluation input does not match its frozen schema." :
    error instanceof SyntaxError ? "Evaluation input is not valid JSON." :
      error instanceof Error ? error.message : "Collection evaluation failed.");
  process.exitCode = 1;
});
