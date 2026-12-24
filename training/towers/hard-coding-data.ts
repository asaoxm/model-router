/**
 * Builds the hard-coding test set from Nebius's published agent runs (CC BY 4.0). Real GitHub
 * issues, each attempted 3 to 5 times by every model in the same agent scaffold. No model is run here.
 *
 *   npx tsx training/towers/hard-coding-data.ts <folder with the downloaded datasets>
 *
 * Only pass or fail, token counts and the issue text are kept; the agents' own words and patches are not.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { zstdDecompressSync } from "node:zlib";
import { asyncBufferFromFile, parquetReadObjects } from "hyparquet";

export const HARD_CODING = "training/data/exports/hard-coding";
export type SetId = "python" | "multilingual" | "longtail";
/** `dev` may be learned from. `test` is only for a finished router: never fit, tune or choose on it. */
export type Split = "dev" | "test";

export interface HardTask { id: string; set: SetId; split: Split; repo: string; language: string; month: string; text: string }
export interface HardSetup { set: SetId; config: string; modelId: string; cachedKnown: boolean }
/** Sums over the runs that were graded. `input` includes `cached`. */
export interface HardCell { config: string; set: SetId; taskId: string; passes: (0 | 1)[]; input: number; cached: number; output: number }
export interface HardData { version: string; revisions: string[]; tasks: HardTask[]; setups: HardSetup[]; cells: HardCell[] }

/**
 * One setup per model and set, all in the common scaffold, at the default effort where several
 * were run. Left out: `deepseek-v32` (0.7% solved, a broken run), `glm-52` (labelled as another model),
 * a second DeepSeek V4 Pro run, and `laguna-m1` (nobody lists a price, so its cost is unknown).
 */
const SETUPS: Record<SetId, Record<string, string>> = {
  python: {
    "swelike-py/claude-opus-5-high-tools-2026": "anthropic/claude-opus-5",
    "swelike-py/claude-opus-4-8-tools-2026": "anthropic/claude-opus-4-8",
    "swelike-py/claude-opus-4-7-tools-2026": "anthropic/claude-opus-4-7",
    "swelike-py/claude-opus-4-6-tools-2026": "anthropic/claude-opus-4-6",
    "swelike-py/claude-sonnet-4-6-tools-2026": "anthropic/claude-sonnet-4-6",
    "swelike-py/gpt-55-2026-04-23-medium-tools-2026": "openai/gpt-5.5",
    "swelike-py/gpt-56-sol-medium-tools-2026": "openai/gpt-5.6-sol",
    "swelike-py/gpt-54-2026-03-05-medium-tools-2026": "openai/gpt-5.4",
    "swelike-py/gemini-31-pro-preview-tools": "google/gemini-3.1-pro-preview",
    "swelike-py/gemini-3-5-flash-tools": "google/gemini-3.5-flash",
    "swelike-py/glm-52-fix": "zhipuai/glm-5.2",
    "swelike-py/glm-51-tools-no-demo": "zhipuai/glm-5.1",
    "swelike-py/glm-47-tools-no-demo": "zhipuai/glm-4.7",
    "swelike-py/kimi-k26-tools-no-demo": "moonshotai/kimi-k2.6",
    "swelike-py/minimax-m3-tools-2026": "minimax/MiniMax-M3",
    "swelike-py/ds-v4-pro-or": "deepseek/deepseek-v4-pro",
    "swelike-py/deepseek-v4-flash": "deepseek/deepseek-v4-flash",
    "swelike-py/mimo-v2.5-pro": "xiaomi/mimo-v2.5-pro",
    "swelike-py/qwen35-397b-a17b-tools-no-demo": "alibaba/qwen3.5-397b-a17b",
    "swelike-py/qwen-36-27b": "alibaba/qwen3.6-27b",
    "swelike-py/qwen-36-moe-35b": "alibaba/qwen3.6-35b-a3b",
    "swelike-py/gemma-4-31B": "google/gemma-4-31b-it",
  },
  multilingual: {
    "fable-5": "anthropic/claude-fable-5",
    "opus-5": "anthropic/claude-opus-5",
    "sonnet-5": "anthropic/claude-sonnet-5",
    "gpt-5.6-sol": "openai/gpt-5.6-sol",
    "gpt-5.6-luna": "openai/gpt-5.6-luna",
    "grok-4.5": "xai/grok-4.5",
    "glm-5.2": "zhipuai/glm-5.2",
    "minimax-m3": "minimax/MiniMax-M3",
    "mimo-v2.5-pro": "xiaomi/mimo-v2.5-pro",
    "deepseek-v4-pro": "deepseek/deepseek-v4-pro",
    "qwen3.6-27b": "alibaba/qwen3.6-27b",
    "qwen3.6-35b-a3b": "alibaba/qwen3.6-35b-a3b",
    "qwen3.5-35b-a3b": "alibaba/qwen3.5-35b-a3b",
  },
  longtail: {
    "swelike__claude-opus-5.5-high": "anthropic/claude-opus-5-5",
    "swelike__gpt-6.1-sol-high": "openai/gpt-6.1-sol",
    "swelike__gpt-5.6-sol-high": "openai/gpt-5.6-sol",
    "swelike__gpt-5.6-luna-xhigh": "openai/gpt-5.6-luna",
    "swelike__kimi-k3.1-pro-max": "moonshotai/kimi-k3.1-pro",
    "swelike__kimi-k3-max": "moonshotai/kimi-k3",
    "swelike__deepseek-v4.1-flash-max": "deepseek/deepseek-v4.1-flash-1017",
    "swelike__deepseek-v4-flash-max": "deepseek/deepseek-v4-flash",
    "swelike__glm-5.3-flash-max": "zhipuai/glm-5.3-flash",
    "swelike__qwen3.8-27b-xhigh": "alibaba/qwen3.8-27b",
    "swelike__qwen3.6-27b-thinking": "alibaba/qwen3.6-27b",
  },
};
/** These runs record the issue exactly as given, without the scaffold's instructions around it. */
const PLAIN_ISSUE = new Set(["claude-code-cli/claude-opus-4-7", "claude-code"]);

/** Whole repositories go to one side, so a router cannot profit from having seen the same project. */
export const splitOf = (repo: string): Split =>
  createHash("sha256").update(`hard-coding.v1:${repo.toLowerCase()}`).digest()[0]! < 128 ? "dev" : "test";

interface RawRow { agent_config_id: string; instance_id: string; repo: string; programming_language: string; task_month: string; run_index: number; resolved: unknown; trajectory: string }
interface Run { config: string; taskId: string; run: number; pass: 0 | 1; input: number; cached: number; output: number }
interface Shard { runs: Run[]; tasks: Omit<HardTask, "set" | "split">[] }

const compressors = { ZSTD: (input: Uint8Array) => zstdDecompressSync(input) };
async function rows<T>(path: string, columns: string[], rowStart?: number, rowEnd?: number): Promise<T[]> {
  return await parquetReadObjects({ file: await asyncBufferFromFile(path), columns, compressors, ...(rowEnd === undefined ? {} : { rowStart, rowEnd }) }) as T[];
}

async function readShard(set: SetId, path: string): Promise<Shard> {
  const shard: Shard = { runs: [], tasks: [] };
  const seen = new Set<string>();
  const configs = (await rows<{ agent_config_id: string }>(path, ["agent_config_id"])).map((row) => row.agent_config_id);
  for (let start = 0; start < configs.length; start += 100) {
    const end = Math.min(configs.length, start + 100);
    if (!configs.slice(start, end).some((config) => SETUPS[set][config] || PLAIN_ISSUE.has(config))) continue;
    const columns = ["agent_config_id", "instance_id", "repo", "programming_language", "task_month", "run_index", "resolved", "trajectory"];
    for (const row of await rows<RawRow>(path, columns, start, end)) {
      const plain = PLAIN_ISSUE.has(row.agent_config_id) && !seen.has(row.instance_id);
      if (!plain && !SETUPS[set][row.agent_config_id]) continue;
      const { prompts, usage } = JSON.parse(row.trajectory) as { prompts: { role: string; content: string }[]; usage: { tokens: { input: number; cached_input: number | null; output: number } } };
      if (plain) {
        seen.add(row.instance_id);
        shard.tasks.push({ id: row.instance_id, repo: row.repo, language: row.programming_language.toLowerCase(), month: row.task_month,
          text: prompts.find((prompt) => prompt.role === "user")!.content.trim() });
      }
      if (!SETUPS[set][row.agent_config_id] || row.resolved === null || row.resolved === undefined) continue;
      shard.runs.push({ config: row.agent_config_id, taskId: row.instance_id, run: Number(row.run_index), pass: Number(row.resolved) ? 1 : 0,
        input: usage.tokens.input, cached: usage.tokens.cached_input ?? 0, output: usage.tokens.output });
    }
  }
  return shard;
}

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

export function assemble(set: SetId, shards: readonly Shard[], extraTasks: Shard["tasks"] = []): Pick<HardData, "tasks" | "setups" | "cells"> {
  const tasks = new Map([...shards.flatMap((shard) => shard.tasks), ...extraTasks].map((task) => [task.id, task]));
  const runs = new Map<string, Run[]>();
  for (const run of shards.flatMap((shard) => shard.runs)) {
    const key = `${run.config}\n${run.taskId}`;
    runs.set(key, [...(runs.get(key) ?? []), run]);
  }
  const cells = [...runs.values()].map((group): HardCell => ({
    config: group[0]!.config, set, taskId: group[0]!.taskId, passes: group.sort((a, b) => a.run - b.run).map((run) => run.pass),
    input: sum(group.map((run) => run.input)), cached: sum(group.map((run) => run.cached)), output: sum(group.map((run) => run.output)),
  })).sort((a, b) => a.taskId.localeCompare(b.taskId) || a.config.localeCompare(b.config));
  const setups = Object.entries(SETUPS[set]).map(([config, modelId]): HardSetup =>
    ({ set, config, modelId, cachedKnown: cells.some((cell) => cell.config === config && cell.cached > 0) }));
  // Compare every model on the same tasks: keep a task only if every setup was graded on it.
  const covered = new Map<string, number>();
  for (const cell of cells) covered.set(cell.taskId, (covered.get(cell.taskId) ?? 0) + 1);
  const kept = [...tasks.values()].filter((task) => covered.get(task.id) === setups.length && task.text.length > 0)
    .map((task): HardTask => ({ ...task, set, split: splitOf(task.repo) })).sort((a, b) => a.id.localeCompare(b.id));
  const ids = new Set(kept.map((task) => task.id));
  return { tasks: kept, setups, cells: cells.filter((cell) => ids.has(cell.taskId)) };
}

async function build(root: string): Promise<void> {
  const files: { set: SetId; path: string }[] = ([
    ["python", "swe-rebench-trajectories/data/python_spring2026"], ["multilingual", "swe-rebench-trajectories/data/multilingual_2026_07"], ["longtail", "longtail-swe-trajectories/data"],
  ] as const).flatMap(([set, folder]) => readdirSync(join(root, folder)).filter((name) => name.endsWith(".parquet")).sort().map((name) => ({ set, path: join(root, folder, name) })));
  // Each file is read in its own process: they are independent, and memory is returned after each.
  const shards = new Array<Shard>(files.length);
  let next = 0;
  const self = fileURLToPath(import.meta.url);
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let at = next++; at < files.length; at = next++) {
      const { stdout } = await promisify(execFile)("npx", ["tsx", self, "--shard", files[at]!.set, files[at]!.path], { maxBuffer: 1 << 28 });
      shards[at] = JSON.parse(stdout) as Shard;
    }
  }));
  const of = (set: SetId) => shards.filter((_, at) => files[at]!.set === set);
  const longtail = (await rows<{ instance_id: string; repo: string; language: string; created_at: unknown; problem_statement: string }>(
    join(root, "longtail-swe-tasks/data/hard.parquet"), ["instance_id", "repo", "language", "created_at", "problem_statement"]))
    .map((row) => ({ id: row.instance_id, repo: row.repo, language: row.language.toLowerCase(), month: String(row.created_at).slice(0, 7), text: row.problem_statement.trim() }));
  const parts = [assemble("python", of("python")), assemble("multilingual", of("multilingual")), assemble("longtail", of("longtail"), longtail)];
  const data: HardData = {
    version: "hard-coding.v1",
    revisions: ["swe-rebench-trajectories", "longtail-swe-trajectories", "longtail-swe-tasks"].map((name) => readFileSync(join(root, name, "REVISION"), "utf8").trim()),
    tasks: parts.flatMap((part) => part.tasks), setups: parts.flatMap((part) => part.setups), cells: parts.flatMap((part) => part.cells),
  };
  mkdirSync(HARD_CODING, { recursive: true });
  const text = JSON.stringify(data);
  writeFileSync(join(HARD_CODING, "dataset.json"), text);
  for (const part of parts) {
    const count = (split: Split) => part.tasks.filter((task) => task.split === split).length;
    console.log(`${part.setups[0]!.set}: ${part.tasks.length} tasks (${count("dev")} dev, ${count("test")} test) in ${new Set(part.tasks.map((task) => task.repo)).size} repositories, ${part.setups.length} models, ${sum(part.cells.map((cell) => cell.passes.length))} runs`);
  }
  console.log(`${HARD_CODING}/dataset.json: sha256 ${createHash("sha256").update(text).digest("hex")}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === "--shard") process.stdout.write(JSON.stringify(await readShard(process.argv[3] as SetId, process.argv[4]!)));
  else if (process.argv[2]) await build(process.argv[2]);
  else throw new Error("Usage: npx tsx training/towers/hard-coding-data.ts <folder with the downloaded datasets>");
}
