/**
 * Builds the local-and-cloud panel from the public LLMRouterBench release (MIT):
 *
 *   npx tsx training/towers/cloud-panel-data.ts <bench-release folder>
 *
 * Keeps the five benchmarks that every kept model answered. An empty answer
 * counts as wrong, because a caller would have received nothing. The answers
 * themselves are not kept.
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

export const PANEL_FOLDER = resolve("training/data/exports/routerlm-cloud-panel");

export const BENCHMARKS = {
  aime: "aime/hybrid",
  livemathbench: "livemathbench/test",
  gpqa: "gpqa/test",
  mmlupro: "mmlupro/test_1000",
  livecodebench: "livecodebench/test",
} as const;
export type Benchmark = keyof typeof BENCHMARKS;

/**
 * Left out: `openrouter` (itself a router), `intern-s1` (up to half its answers
 * are empty), `MiMo-7B-RL-0530` (every answer cut at 2,048 tokens), and runs
 * that do not cover all five benchmarks.
 */
const EXCLUDED = new Set([
  "openrouter", "intern-s1", "intern-s1-new", "MiMo-7B-RL-0530",
  "qwen3-235b-a22b-thinking", "qwen3-235b-a22b-no-thinking", "deepseek-v3.1-terminus",
]);

export interface PanelPrompt { id: string; benchmark: Benchmark; text: string }
export interface PanelAnswer { correct: 0 | 1; promptTokens: number; completionTokens: number; costUsd: number }
export interface PanelData {
  prompts: PanelPrompt[];
  models: string[];
  /** answers[model][prompt] */
  answers: PanelAnswer[][];
}

interface RawRecord {
  origin_query: string; score: number; prompt_tokens: number; completion_tokens: number; cost: number;
}

async function readRun(root: string, benchmark: Benchmark, model: string): Promise<RawRecord[]> {
  const folder = join(root, BENCHMARKS[benchmark], model);
  const files = (await readdir(folder)).filter((name) => name.endsWith(".json"));
  if (files.length !== 1) throw new Error(`${folder} should hold one run, found ${files.length}.`);
  return (JSON.parse(await readFile(join(folder, files[0]!), "utf8")) as { records: RawRecord[] }).records;
}

async function main(root: string): Promise<void> {
  const names = Object.keys(BENCHMARKS) as Benchmark[];
  const folders = await Promise.all(names.map((name) => readdir(join(root, BENCHMARKS[name]))));
  const models = folders[0]!.filter((model) => !EXCLUDED.has(model) && folders.every((list) => list.includes(model))).sort();
  const prompts: PanelPrompt[] = [];
  const answers: PanelAnswer[][] = models.map(() => []);

  for (const benchmark of names) {
    let expected: string[] = [];
    let kept: number[] = [];
    for (const [m, model] of models.entries()) {
      const records = await readRun(root, benchmark, model);
      const queries = records.map((record) => record.origin_query);
      if (m === 0) {
        expected = queries;
        const first = new Map<string, number>();
        queries.forEach((query, at) => { if (!first.has(query)) first.set(query, at); });
        kept = [...first.values()];
        for (const at of kept) {
          const hash = createHash("sha256").update(queries[at]!).digest("hex").slice(0, 16);
          prompts.push({ id: `${benchmark}:${hash}`, benchmark, text: queries[at]! });
        }
      }
      if (queries.length !== expected.length || queries.some((query, at) => query !== expected[at])) {
        throw new Error(`${model} answered different ${benchmark} prompts.`);
      }
      for (const at of kept) {
        const record = records[at]!;
        if (record.score !== 0 && record.score !== 1) throw new Error(`${model} has a ${benchmark} score of ${record.score}.`);
        answers[m]!.push({
          correct: record.score, promptTokens: record.prompt_tokens,
          completionTokens: record.completion_tokens, costUsd: record.cost,
        });
      }
    }
    console.log(`${benchmark}: ${kept.length} prompts`);
  }

  await mkdir(PANEL_FOLDER, { recursive: true });
  await writeFile(join(PANEL_FOLDER, "dataset.json"), JSON.stringify({ prompts, models, answers } satisfies PanelData));
  await writeFile(join(PANEL_FOLDER, "embedding-input.json"), JSON.stringify(prompts.map(({ id, text }) => ({ id, text }))));
  for (const [m, model] of models.entries()) {
    const correct = answers[m]!.reduce((sum, answer) => sum + answer.correct, 0);
    const cost = answers[m]!.reduce((sum, answer) => sum + answer.costUsd, 0);
    console.log(`${model.padEnd(34)} ${correct} of ${prompts.length}, $${cost.toFixed(2)}`);
  }
}

if (process.argv[1]?.endsWith("cloud-panel-data.ts")) {
  const root = process.argv[2];
  if (!root) throw new Error("Usage: npx tsx training/towers/cloud-panel-data.ts <bench-release folder>");
  await main(resolve(root));
}
