/**
 * Collects published coding-agent results where several models tried the same tasks. Reads only
 * result columns and issue text over HTTP ranges, never the transcripts.
 *
 *   npx tsx training/towers/agent-runs-fetch.ts /mnt/d/router-data/agent-runs
 *
 * One JSON file per source run is written to the given folder; existing files are kept.
 */
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { zstdDecompressSync } from "node:zlib";
import { asyncBufferFromUrl, parquetReadObjects } from "hyparquet";

const HUB = "https://huggingface.co";
const compressors = { ZSTD: (input: Uint8Array) => zstdDecompressSync(input) };
/** One attempt. Cost is what the publisher recorded, in USD. */
export interface RawRun { id: string; pass: 0 | 1; cost: number | null; calls: number | null; input?: number; cached?: number; output?: number }
export interface RawTask { id: string; repo?: string; text: string }

async function get(url: string): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, { signal: AbortSignal.timeout(60_000) }).catch(() => null);
    if (response && (response.ok || response.status === 404)) return response;
    if (attempt === 4) throw new Error(`${url}: ${response?.status ?? "no answer"}`);
    await new Promise((resolve) => setTimeout(resolve, 2_000 * attempt));
  }
}

async function columns(dataset: string, revision: string, match: RegExp, names: string[]): Promise<Record<string, unknown>[]> {
  const tree = await (await get(`${HUB}/api/datasets/${dataset}/tree/${revision}?recursive=true`)).json() as { path: string; size: number }[];
  const files = tree.filter(({ path }) => path.endsWith(".parquet") && match.test(path));
  const parts = await Promise.all(files.map(async ({ path, size }) => {
    const file = await asyncBufferFromUrl({ url: `${HUB}/datasets/${dataset}/resolve/${revision}/${path}`, byteLength: size });
    return await parquetReadObjects({ file, columns: names, compressors }) as Record<string, unknown>[];
  }));
  return parts.flat();
}
const revisionOf = async (dataset: string) => (await (await get(`${HUB}/api/datasets/${dataset}`)).json() as { sha: string }).sha;

const number = (value: unknown) => value === null || value === undefined ? null : Number(value);
const EXPERIMENTS = "SWE-bench/experiments";
type Job = { name: string; run: () => Promise<unknown> };

async function experiments(): Promise<Job[]> {
  const commit = (await (await get(`https://api.github.com/repos/${EXPERIMENTS}/commits/main`)).json() as { sha: string }).sha;
  const jobs = await Promise.all((["verified", "multilingual"] as const).map(async (split) => {
    const entries = await (await get(`https://api.github.com/repos/${EXPERIMENTS}/contents/evaluation/${split}?ref=${commit}`)).json() as { name: string }[];
    return entries.filter(({ name }) => /^\d+_mini-v/.test(name)).map(({ name }): Job => ({
      name: `swebench-${split}__${name}`,
      run: async () => {
        const response = await get(`https://raw.githubusercontent.com/${EXPERIMENTS}/${commit}/evaluation/${split}/${name}/per_instance_details.json`);
        if (response.status === 404) return { revision: commit, runs: [] };
        const rows = await response.json() as Record<string, { cost?: number; api_calls?: number; resolved: boolean }>;
        return { revision: commit, runs: Object.entries(rows).map(([id, row]): RawRun => ({ id, pass: row.resolved ? 1 : 0, cost: number(row.cost), calls: number(row.api_calls) })) };
      },
    }));
  }));
  return jobs.flat();
}

async function sweRouter(): Promise<Job[]> {
  const all = await (await get(`${HUB}/api/datasets?author=SWE-Router&limit=100`)).json() as { id: string }[];
  return all.map(({ id }) => id).filter((id) => /\/v[34]-\dk-traj-(?!.*router)/.test(id)).map((id): Job => ({
    name: `swe-router__${id.split("/")[1]}`,
    run: async () => {
      const revision = await revisionOf(id);
      // One of the sets has no cost column.
      const rows = await columns(id, revision, /./, ["instance_id", "resolved", "instance_cost", "api_calls"])
        .catch(() => columns(id, revision, /./, ["instance_id", "resolved"]));
      return { revision, runs: rows.filter((row) => typeof row.resolved === "boolean").map((row): RawRun => ({ id: String(row.instance_id), pass: row.resolved ? 1 : 0, cost: number(row.instance_cost), calls: number(row.api_calls) })) };
    },
  }));
}

const TASKFLOW = "JetBrains-Research/SWE-TaskFlow-SWE-Bench-Pro-Trajectories";
const taskflow: Job[] = ["luna", "terra", "mini", "gemini_3_7_flash"].map((model) => ({
  name: `swe-bench-pro__${model}`,
  run: async () => {
    const revision = await revisionOf(TASKFLOW);
    const rows = await columns(TASKFLOW, revision, new RegExp(`data/single_prompt/${model}-run`), ["instance_id", "status", "resolved", "cost_usd", "input_tokens", "cached_input_tokens", "output_tokens", "api_calls"]);
    return { revision, runs: rows.filter((row) => row.status !== "failed").map((row): RawRun => ({ id: String(row.instance_id), pass: row.resolved ? 1 : 0, cost: number(row.cost_usd), calls: number(row.api_calls),
      input: Number(row.input_tokens ?? 0), cached: Number(row.cached_input_tokens ?? 0), output: Number(row.output_tokens ?? 0) })) };
  },
}));

const texts: Job[] = ([
  ["swebench-verified", "princeton-nlp/SWE-bench_Verified", /./], ["swebench-multilingual", "SWE-bench/SWE-bench_Multilingual", /./],
  ["swe-bench-pro", "ScaleAI/SWE-bench_Pro", /./],
  ["swe-router-v3", "SWE-Router/swe-smith-traj-repowise-v3-subset-2k-unique-filtered", /./], ["swe-router-v4", "SWE-Router/swe-smith-traj-repowise-v4-subset-4k", /./],
] as const).map(([name, dataset, match]) => ({
  name: `tasks__${name}`,
  run: async () => {
    const revision = await revisionOf(dataset);
    const rows = await columns(dataset, revision, match, ["instance_id", "repo", "problem_statement"]);
    return { revision, tasks: rows.map((row): RawTask => ({ id: String(row.instance_id), repo: String(row.repo), text: String(row.problem_statement).trim() })) };
  },
}));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const folder = process.argv[2];
  if (!folder) throw new Error("Usage: npx tsx training/towers/agent-runs-fetch.ts <folder for the results>");
  mkdirSync(folder, { recursive: true });
  const jobs = [...texts, ...taskflow, ...await sweRouter(), ...await experiments()];
  let next = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let job = jobs[next++]; job; job = jobs[next++]) {
      const path = join(folder, `${job.name}.json`);
      if (existsSync(path)) continue;
      try {
        const result = await job.run() as { revision: string; runs?: RawRun[]; tasks?: RawTask[] };
        writeFileSync(`${path}.part`, JSON.stringify(result));
        renameSync(`${path}.part`, path);
        const ids = new Set((result.runs ?? result.tasks ?? []).map(({ id }) => id));
        console.log(`${job.name}: ${(result.runs ?? result.tasks ?? []).length} rows, ${ids.size} tasks${result.runs?.length ? `, ${(100 * result.runs.reduce((sum, { pass }) => sum + pass, 0) / result.runs.length).toFixed(1)}% solved` : ""}`);
      } catch (error) {
        console.log(`${job.name}: FAILED ${(error as Error).message.slice(0, 200)}`);
      }
    }
  }));
}
