/**
 * Keeps a short form of each step of published cheap-model runs, to test whether the first steps
 * tell how a run will end. Tasks of the `holdout` split are skipped.
 *
 *   npx tsx training/towers/agent-steps-fetch.ts <flash|mini|luna|terra> /mnt/d/router-data/agent-steps
 *
 * The files hold model-written text. They stay outside the repository and must not be published.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { zstdDecompressSync } from "node:zlib";
import { asyncBufferFromUrl, parquetMetadataAsync, parquetReadObjects } from "hyparquet";
import { AGENT_RUNS, taskKey, type RunData } from "./agent-runs-data";

const HUB = "https://huggingface.co";
const compressors = { ZSTD: (input: Uint8Array) => zstdDecompressSync(input) };
const TASKFLOW = "JetBrains-Research/SWE-TaskFlow-SWE-Bench-Pro-Trajectories";
const JOBS: Record<string, { source: string; config: string; dataset: string; files: RegExp }> = {
  flash: { source: "swe-router", config: "deepseek-v4-flash", dataset: "SWE-Router/v3-2k-traj-deepseek-v4-flash", files: /./ },
  mini: { source: "swe-router", config: "gpt-5-mini", dataset: "SWE-Router/v3-2k-traj-gpt-5-mini", files: /./ },
  luna: { source: "swe-bench-pro", config: "luna", dataset: TASKFLOW, files: /single_prompt\/luna/ },
  terra: { source: "swe-bench-pro", config: "terra", dataset: TASKFLOW, files: /single_prompt\/terra/ },
};
/** Later steps are only counted, except the final ones. */
const KEEP = 20;

export interface Step { think: string; command: string; output: string; size: number; failed: boolean }
/** `patch` is cut at 4,000 characters, `whole` at 12,000. */
export interface StepRun { source: string; config: string; id: string; pass: 0 | 1; cost: number; calls: number; stepCosts: number[]; steps: Step[]; total: number; last: Step[]; patch: string; whole: string }

const clip = (text: string, head: number, tail = 0) => text.length <= head + tail ? text : `${text.slice(0, head)} … ${tail ? text.slice(-tail) : ""}`;
const step = (think: string, command: string, raw: string, code: number | null): Step =>
  ({ think: clip(think.trim(), 500), command: clip(command.trim(), 600), output: clip(raw.trim(), 500, 200), size: raw.length, failed: code === null ? /Traceback|No such file|command not found|Error:/.test(raw) : code !== 0 });

type Message = Record<string, unknown>;
/** Plain chat turns: a thought with one command, then its result. */
export function chatSteps(messages: readonly Message[]): Step[] {
  const steps: Step[] = [];
  for (let at = 2; at + 1 < messages.length; at++) {
    if (messages[at]!.role !== "assistant" || messages[at + 1]!.role !== "user") continue;
    const text = String(messages[at]!.content);
    const result = String(messages[at + 1]!.content);
    const command = /```(?:bash|sh|\w*)\n([\s\S]*?)```/.exec(text)?.[1] ?? "";
    const code = /<returncode>(-?\d+)<\/returncode>/.exec(result)?.[1];
    steps.push(step(text.replace(/```[\s\S]*?```/g, ""), command, result.replace(/<\/?(?:output|returncode)>/g, ""), code === undefined ? null : Number(code)));
  }
  return steps;
}
/** Response objects with commands, then one result object per command. */
export function responseSteps(messages: readonly Message[]): Step[] {
  const steps: Step[] = [];
  for (let at = 0; at < messages.length; at++) {
    const { object, output, extra } = messages[at] as { object?: string; output?: { type: string; content?: { text?: string }[] }[]; extra?: { actions?: { command?: string }[] } };
    if (object !== "response") continue;
    const think = (output ?? []).filter(({ type }) => type === "message").flatMap(({ content }) => (content ?? []).map(({ text }) => text ?? "")).join("\n");
    let raw = "", code: number | null = null;
    for (let next = at + 1; next < messages.length && messages[next]!.object !== "response"; next++) {
      const result = (messages[next]!.extra ?? {}) as { raw_output?: string; returncode?: number };
      raw += result.raw_output ?? "";
      if (typeof result.returncode === "number") code = Math.max(code ?? 0, Math.abs(result.returncode));
    }
    steps.push(step(think, (extra?.actions ?? []).map(({ command }) => command ?? "").join("\n"), raw, code));
  }
  return steps;
}

async function main(): Promise<void> {
  const job = JOBS[process.argv[2] ?? ""];
  const folder = process.argv[3];
  if (!job || !folder) throw new Error("Usage: npx tsx training/towers/agent-steps-fetch.ts <flash|mini|luna|terra> <folder>");
  const { source, config, dataset, files } = job;
  const data = JSON.parse(readFileSync(join(AGENT_RUNS, "dataset.json"), "utf8")) as RunData;
  const wanted = new Set(data.tasks.filter((task) => task.source === source && task.split === "train").map((task) => task.id));
  const tree = await (await fetch(`${HUB}/api/datasets/${dataset}/tree/main?recursive=true`)).json() as { path: string; size: number }[];
  const flow = dataset === TASKFLOW;
  const kept: StepRun[] = [];
  await Promise.all(tree.filter(({ path }) => path.endsWith(".parquet") && files.test(path)).map(async ({ path, size }) => {
    const url = `${HUB}/datasets/${dataset}/resolve/main/${path}`;
    const bytes = await (await fetch(url)).arrayBuffer().catch(() => null);
    const file = bytes ?? await asyncBufferFromUrl({ url, byteLength: size });
    const rows = Number((await parquetMetadataAsync(file)).num_rows);
    const names = flow ? ["instance_id", "resolved", "status", "cost_usd", "api_calls", "messages", "submission"] : ["instance_id", "resolved", "instance_cost", "api_calls", "step_cost_list", "messages"];
    for (let start = 0; start < rows; start += 200) {
      for (const row of await parquetReadObjects({ file, columns: names, compressors, rowStart: start, rowEnd: Math.min(rows, start + 200) }) as Record<string, unknown>[]) {
        const id = taskKey(String(row.instance_id));
        if (!wanted.has(id) || typeof row.resolved !== "boolean" || row.status === "failed") continue;
        const messages = (typeof row.messages === "string" ? JSON.parse(row.messages) : row.messages) as Message[];
        const steps = flow ? responseSteps(messages) : chatSteps(messages);
        const costs = flow ? messages.filter((message) => message.object === "response").map((message) => Number((message.extra as { cost?: number } | undefined)?.cost ?? 0)) : (row.step_cost_list as number[] | null ?? []);
        const submitted = String((flow ? row.submission : messages.at(-1)?.content) ?? "");
        kept.push({ source, config, id, pass: row.resolved ? 1 : 0, cost: Number(row.cost_usd ?? row.instance_cost ?? 0), calls: Number(row.api_calls), stepCosts: costs,
          steps: steps.slice(0, KEEP), total: steps.length, last: steps.slice(-3), patch: clip(submitted, 4000), whole: clip(submitted, 12_000) });
      }
    }
  }));
  mkdirSync(folder, { recursive: true });
  const path = join(folder, `${source}__${config}.jsonl`);
  writeFileSync(`${path}.part`, kept.map((run) => JSON.stringify(run)).join("\n"));
  renameSync(`${path}.part`, path);
  const middle = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1];
  console.log(`${source} ${config}: ${kept.length} runs of ${new Set(kept.map((run) => run.id)).size} tasks, ${(100 * kept.reduce((sum, run) => sum + run.pass, 0) / kept.length).toFixed(1)}% solved, middle length ${middle(kept.map((run) => run.total))} steps, step costs for ${kept.filter((run) => run.stepCosts.length).length}, failed-step share ${(kept.reduce((sum, run) => sum + run.steps.filter((entry) => entry.failed).length, 0) / kept.reduce((sum, run) => sum + run.steps.length, 0)).toFixed(3)}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
