/**
 * Builds the training set for a router of coding agents: which model solved which task, at what
 * cost. Published results only; no transcript is stored.
 *
 *   npx tsx training/towers/agent-runs-fetch.ts /mnt/d/router-data/agent-runs
 *   npx tsx training/towers/agent-runs-data.ts /mnt/d/router-data/agent-runs
 *
 * No repository of the hard-coding `test` issues is in it. One repository in five is set aside as
 * `holdout`, for one check of a finished router.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { abilityOf } from "../../server/router/value/ability";
import { parseValueArtifact } from "../../server/router/value/rank";
import type { RawRun, RawTask } from "./agent-runs-fetch";
import { HARD_CODING, type HardData } from "./hard-coding-data";
import { cellCost, loadSetups, usualCachedShare } from "./hard-coding-eval";

export const AGENT_RUNS = "training/data/exports/agent-runs";
export type RunSplit = "train" | "holdout";
export interface RunTask { id: string; source: string; split: RunSplit; repo: string; text: string }
/** One model in one agent on one source. `ability` is null when nothing published places the model. */
export interface RunSetup { source: string; config: string; model: string; ability: number | null }
/** `cost` is the mean USD per attempt, as recorded or, for the Nebius sets, at list prices. */
export interface RunCell { source: string; config: string; taskId: string; passes: (0 | 1)[]; cost: number | null }
export interface RunData { version: string; tasks: RunTask[]; setups: RunSetup[]; cells: RunCell[] }

/** Published labels that contradict the publisher's own score: 10% against 52.8%, and 0% against 69.6%. */
const BROKEN = new Set(["20250720_mini-v0.0.0-claude-3-7-sonnet-20250219", "20260226_mini-v2.0.0_gemini-3-pro-high"]);
/** Tasks tried by fewer models say little about which model fits. */
const MIN_MODELS = 4;

/** `swesmith/Cog-Creators__Red-DiscordBot.33e0eac7` and `Cog-Creators/Red-DiscordBot` are one project, and so are forks. */
export const projectOf = (repo: string): string =>
  repo.toLowerCase().replace(/^swesmith\//, "").replace("__", "/").replace(/\.[0-9a-f]{8}$/, "").split("/").at(-1)!;

export const runSplitOf = (project: string): RunSplit =>
  createHash("sha256").update(`agent-runs.v1:${project}`).digest()[0]! < 51 ? "holdout" : "train";

/** `20260217_mini-v2.0.0_claude-4-5-opus-high` becomes `claude-opus-4.5`, the spelling of the ability index. */
export function modelOf(config: string): string {
  const name = config.toLowerCase().replace(/^\d+_mini-v[\d.]+(?:a\d+)?[-_]/, "").replace(/^v\d-\dk-traj-/, "")
    .replace(/-\d{4}-\d{2}-\d{2}/, "").replace(/-20\d{6}$/, "").replace(/-(?:high|preview|reasoner|instruct)\b/g, "");
  const claude = /^(?:claude-)?(?:(\d(?:[-.]\d)?)-(opus|sonnet|haiku)|(opus|sonnet|haiku)-(\d(?:[-.]\d)?))$/.exec(name);
  if (claude) return `claude-${claude[2] ?? claude[3]}-${(claude[1] ?? claude[4])!.replace("-", ".")}`;
  return ({ luna: "gpt-5.6-luna", terra: "gpt-5.6-terra", mini: "gpt-5.4-mini", gemini_3_7_flash: "gemini-3.7-flash",
    "deepseek-3-2": "deepseek-v3.2", "minimax-2-5": "minimax-m2.5", "llama-4-maverick-17b": "llama-4-maverick" } as Record<string, string>)[name]
    ?? name.replace(/(\d)-(\d)(?=-|$)/g, "$1.$2");
}

const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

/** SWE-bench Pro ids carry a build suffix that differs between publishers. */
export const taskKey = (id: string) => id.startsWith("instance_") ? id.toLowerCase().replace(/-v(?:nan|[0-9a-f]+)$/, "") : id;

function build(folder: string): RunData {
  const read = (name: string) => JSON.parse(readFileSync(join(folder, name), "utf8")) as { runs?: RawRun[]; tasks?: RawTask[] };
  const names = readdirSync(folder).filter((name) => name.endsWith(".json")).sort();
  const hard = JSON.parse(readFileSync(join(HARD_CODING, "dataset.json"), "utf8")) as HardData;
  const banned = new Set(hard.tasks.filter((task) => task.split === "test").map((task) => projectOf(task.repo)));
  const known = new Set(hard.tasks.filter((task) => task.split === "dev").map((task) => projectOf(task.repo)));
  const { ability } = parseValueArtifact(readFileSync("catalog/research/router-value.v1.json", "utf8"));
  const index = (model: string) => { const found = abilityOf({ names: [model], reasoning: false }, ability); return found?.source === "published" ? found.index : null; };

  const texts = new Map<string, { source: string; repo: string; text: string }>();
  for (const name of names.filter((entry) => entry.startsWith("tasks__"))) {
    const source = name.slice(7, -5).replace(/-v[34]$/, "");
    for (const task of read(name).tasks!) if (task.text) texts.set(`${source}\n${taskKey(task.id)}`, { source, repo: task.repo!, text: task.text });
  }
  const setups: RunSetup[] = [];
  const cells = new Map<string, RunCell>();
  for (const name of names.filter((entry) => !entry.startsWith("tasks__"))) {
    const at = name.indexOf("__");
    const [source, entry] = [name.slice(0, at), name.slice(at + 2, -5)];
    // The v4 sets contain every v3 attempt again; the ones that add tasks replace the v3 file.
    if (BROKEN.has(entry) || names.includes(`${source}__${entry.replace("v3-2k", "v4-4k")}.json`) && entry.startsWith("v3-2k")) continue;
    const runs = read(name).runs!;
    if (!runs.length) continue;
    const config = entry.replace(/^v\d-\dk-traj-/, "");
    const byTask = new Map<string, RawRun[]>();
    for (const run of runs) byTask.set(taskKey(run.id), [...(byTask.get(taskKey(run.id)) ?? []), run]);
    setups.push({ source, config, model: modelOf(entry), ability: index(modelOf(entry)) });
    for (const [taskId, group] of byTask) {
      const costs = group.flatMap((run) => run.cost ? [run.cost] : []);
      cells.set(`${source}\n${config}\n${taskId}`, { source, config, taskId, passes: group.map((run) => run.pass), cost: costs.length ? mean(costs) : null });
    }
  }
  const tasks: RunTask[] = [];
  const counts = new Map<string, number>();
  for (const cell of cells.values()) counts.set(`${cell.source}\n${cell.taskId}`, (counts.get(`${cell.source}\n${cell.taskId}`) ?? 0) + 1);
  for (const [key, { source, repo, text }] of texts) {
    const project = projectOf(repo);
    if (banned.has(project) || (counts.get(key) ?? 0) < MIN_MODELS) continue;
    tasks.push({ id: key.split("\n")[1]!, source, split: known.has(project) ? "train" : runSplitOf(project), repo: project, text });
  }
  // The development issues of the hard-coding set, in the same form.
  for (const task of hard.tasks) if (task.split === "dev") tasks.push({ id: task.id, source: `nebius-${task.set}`, split: "train", repo: projectOf(task.repo), text: task.text });
  for (const setup of loadSetups(hard)) {
    const source = `nebius-${setup.set}`;
    setups.push({ source, config: setup.config, model: setup.modelId.split("/")[1]!, ability: setup.ability });
    for (const cell of hard.cells) if (cell.set === setup.set && cell.config === setup.config) {
      cells.set(`${source}\n${cell.config}\n${cell.taskId}`, { source, config: cell.config, taskId: cell.taskId, passes: cell.passes, cost: cellCost(cell, setup, usualCachedShare(hard, setup.set)) });
    }
  }
  const kept = new Set(tasks.map((task) => `${task.source}\n${task.id}`));
  return { version: "agent-runs.v1", tasks, setups, cells: [...cells.values()].filter((cell) => kept.has(`${cell.source}\n${cell.taskId}`)) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error("Usage: npx tsx training/towers/agent-runs-data.ts <folder with the fetched results>");
  const data = build(process.argv[2]);
  mkdirSync(AGENT_RUNS, { recursive: true });
  const text = JSON.stringify(data);
  writeFileSync(join(AGENT_RUNS, "dataset.json"), text);
  for (const source of [...new Set(data.tasks.map((task) => task.source))]) {
    const tasks = data.tasks.filter((task) => task.source === source);
    const cells = data.cells.filter((cell) => cell.source === source);
    const setups = data.setups.filter((setup) => setup.source === source);
    const holdout = tasks.filter((task) => task.split === "holdout");
    console.log(`${source}: ${tasks.length} tasks (${holdout.length} holdout) in ${new Set(tasks.map((task) => task.repo)).size} projects, ${setups.length} models, ${cells.reduce((sum, cell) => sum + cell.passes.length, 0)} attempts, ${(100 * mean(cells.map((cell) => mean(cell.passes)))).toFixed(0)}% solved`);
    console.log(`  ${setups.map((setup) => `${setup.model}:${setup.ability?.toFixed(0) ?? "?"}`).join(" ")}`);
  }
  console.log(`train ${data.tasks.filter((task) => task.split === "train").length}, holdout ${data.tasks.filter((task) => task.split === "holdout").length}; ${data.cells.length} task and model pairs; sha256 ${createHash("sha256").update(text).digest("hex")}`);
}
