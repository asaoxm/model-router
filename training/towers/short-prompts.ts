/**
 * Easier and shorter prompts to train on beside the main panel, whose prompts are hard and
 * invite long answers. Three sources, each a set of prompts that some models answered:
 *
 * - `bench`: eleven easier LLMRouterBench benchmarks (MIT), answered by the panel's small models;
 * - `local`: the local study prompts, answered by the eight local builds;
 * - `live`: 120 study and pilot prompts, answered by current cloud models on free quotas.
 *
 * Nothing here comes from the 528-prompt test set, which includes the live check's 60 prompts.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PANEL_FOLDER, type PanelData } from "./cloud-panel-data";
import { pilotTasks } from "./pilot-tasks";
import { CALIBRATION, LIVE, promptText, shardFile, type Answer } from "./value-live";

const EASY_BENCHMARKS = ["arcc/test", "winogrande/valid", "medqa/test", "finqa/test", "math500/test", "mathbench/test", "mbpp/test", "bbh/test", "meld/test", "emorynlp/test", "korbench/test"];
const PER_BENCHMARK = 40;
const EXPORTS = "training/data/exports";
const BENCH_EXTRACT = join(PANEL_FOLDER, "short-prompts.json");

export interface ShortAnswer { model: string; correct: number; tokens: number }
/** `group` is what a fair test hides together: a benchmark, or one kind of task in every source. */
export interface ShortPrompt { id: string; source: "bench" | "local" | "live"; group: string; text: string; answers: ShortAnswer[] }

const read = <T>(path: string) => JSON.parse(readFileSync(path, "utf8")) as T;

function benchPrompts(root: string, models: readonly string[]): ShortPrompt[] {
  type Raw = { prompt: string; score: number; completion_tokens: number };
  return EASY_BENCHMARKS.flatMap((benchmark) => {
    const folder = join(root, benchmark);
    const present = new Set(readdirSync(folder));
    const runs = models.filter((model) => present.has(model)).map((model) => {
      const files = readdirSync(join(folder, model)).filter((name) => name.endsWith(".json"));
      if (files.length !== 1) throw new Error(`${benchmark}/${model} should hold one run.`);
      return { model, records: read<{ records: Raw[] }>(join(folder, model, files[0]!)).records };
    });
    const { records } = runs[0]!;
    const order = (at: number) => createHash("sha256").update(`short:${records[at]!.prompt}`).digest("hex");
    return records.map((_, at) => at).sort((a, b) => order(a).localeCompare(order(b))).slice(0, PER_BENCHMARK).map((at): ShortPrompt => ({
      // The full wording, with its answer format, because the format decides the length.
      id: `${benchmark}:${at}`, source: "bench", group: benchmark.split("/")[0]!, text: records[at]!.prompt,
      answers: runs.flatMap(({ model, records: rows }) => rows[at]?.prompt === records[at]!.prompt
        ? [{ model, correct: rows[at]!.score, tokens: rows[at]!.completion_tokens }] : []),
    }));
  });
}

function localPrompts(): ShortPrompt[] {
  type Shard = { model: string; answers: { taskId: string; score: number; tokens: number }[] };
  const study = read<{ tasks: { id: string; source: string; prompt: string }[] }>(`${EXPORTS}/routerlm-local-study/dataset.json`).tasks;
  const shards = (folder: string) => Array.from({ length: 8 }, (_, at) => read<Shard>(`${EXPORTS}/routerlm-agreement/${folder}answers-${at}.json`));
  const collect = (from: Shard[], id: string) => from.flatMap(({ model, answers }) => answers.filter((row) => row.taskId === id).map((row) => ({ model, correct: row.score, tokens: row.tokens })));
  const plain = shards("");
  const worked = shards("maths-work/");
  return study.flatMap((task): ShortPrompt[] => [
    { id: task.id, source: "local", group: task.source, text: task.prompt, answers: collect(plain, task.id) },
    ...task.source === "gsm8k" ? [{ id: `${task.id}:work`, source: "local" as const, group: task.source, text: promptText(task), answers: collect(worked, task.id) }] : [],
  ]);
}

function livePrompts(): ShortPrompt[] {
  const prompts = read<{ id: string; source: string; text: string }[]>(join(CALIBRATION, "prompts.json"));
  const pilot = new Set(pilotTasks.map(({ id }) => id));
  const runs = LIVE.flatMap((option) => {
    try { return [{ model: option.modelId, rows: new Map(read<Answer[]>(join(CALIBRATION, shardFile(option))).map((row) => [row.taskId, row])) }]; } catch { return []; }
  });
  return prompts.map((prompt): ShortPrompt => ({
    id: `live:${prompt.id}`, source: "live", group: pilot.has(prompt.id) ? "pilot" : prompt.source, text: prompt.text,
    answers: runs.flatMap(({ model, rows }) => { const row = rows.get(prompt.id); return row ? [{ model, correct: row.score, tokens: row.outputTokens }] : []; }),
  })).filter(({ answers }) => answers.length >= 3);
}

/** Reads the release once and keeps a small extract beside the panel. */
export function saveBenchPrompts(root: string, panelModels: readonly string[]): void {
  writeFileSync(BENCH_EXTRACT, JSON.stringify(benchPrompts(root, panelModels)));
}

export const shortPrompts = (): ShortPrompt[] => [...read<ShortPrompt[]>(BENCH_EXTRACT), ...localPrompts(), ...livePrompts()];

if (process.argv[1]?.endsWith("short-prompts.ts")) {
  const root = process.argv[2];
  if (!root) throw new Error("Usage: npx tsx training/towers/short-prompts.ts <bench-release folder>");
  saveBenchPrompts(root, read<PanelData>(join(PANEL_FOLDER, "dataset.json")).models);
}

