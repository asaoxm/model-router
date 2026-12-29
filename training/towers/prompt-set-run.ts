/**
 * Answers the prompt-improvement test set with a local model, and rewrites its weak drafts with the
 * project's own optimizer. Free, local and resumable. Work on `dev`; keep `test` for a final check.
 *
 *   export OLLAMA_ORIGIN=http://127.0.0.1:11435
 *   npx tsx training/towers/prompt-set-run.ts rewrite dev qwen3.5:2b
 *   npx tsx training/towers/prompt-set-run.ts answer dev qwen3.5:4b-q4_K_M clear loose messy missing care-messy qwen3.5:2b/messy
 *   npx tsx training/towers/prompt-set-run.ts report dev
 *
 * Versions: clear, loose, messy, missing; care-<draft> adds one fixed sentence instead of a rewrite;
 * told-missing adds the left-out fact to every such draft, the best that asking could do;
 * <editor>/<draft> is the optimizer's rewrite. When the optimizer asks about a missing draft, the
 * left-out fact is added, as a user would answer. Start Ollama with OLLAMA_NUM_PARALLEL=4.
 * EDITOR_TAG=+ask saves rewrites under another editor name, to compare two versions of the optimizer.
 * DRAFTS=messy,missing rewrites only those drafts. FACT_MODEL=name looks for missing facts with another model.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createOllamaPromptOptimizer } from "../../server/adapters/ollama-optimizer";
import { mcnemarExact } from "../../server/bench/stats/mcnemar";
import { PROMPT_SET, type DraftKind, type PromptSet, type PromptTask } from "./prompt-set-data";
import { scoreAnswer } from "./prompt-set-score";

const PARALLEL = 4;
const CARE = "My message may be messy or have typos. Work out what I am asking for and use every detail.\n\n";
const DRAFTS: DraftKind[] = ["loose", "messy", "missing"];
interface Rewrite { id: string; draft: DraftKind; editor: string; prompt: string; asked: boolean; question: string | null; source: string; notes: string[] }
interface Answer { id: string; version: string; model: string; promptSha: string; pass: boolean; cut: boolean; answer: string }

const readLines = <T>(file: string): T[] => existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as T) : [];
const rewritesFile = join(PROMPT_SET, "rewrites.jsonl"), answersFile = join(PROMPT_SET, "answers.jsonl");
const sha = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** The text a version sends, or null when the task has no such version. */
export function versionPrompt(task: PromptTask, version: string, rewrites: ReadonlyMap<string, Pick<Rewrite, "prompt" | "asked">>): string | null {
  if (version === "clear") return task.clear;
  if (version === "told-missing") return task.drafts.missing === null ? null : `${task.drafts.missing}\n${task.omitted}`;
  const care = version.startsWith("care-");
  const slash = version.lastIndexOf("/");
  const draft = (slash > 0 ? version.slice(slash + 1) : version.replace("care-", "")) as DraftKind;
  if (!DRAFTS.includes(draft)) throw new Error(`Unknown version ${version}.`);
  const text = task.drafts[draft];
  if (text === null) return null;
  if (slash < 0) return care ? CARE + text : text;
  const rewrite = rewrites.get(`${task.id}\n${draft}\n${version.slice(0, slash)}`);
  if (!rewrite) return null;
  return rewrite.asked && draft === "missing" ? `${rewrite.prompt}\n${task.omitted}` : rewrite.prompt;
}

async function pool<T>(items: readonly T[], work: (item: T, worker: number) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: PARALLEL }, async (_, worker) => { for (let item = queue.shift(); item; item = queue.shift()) await work(item, worker); }));
}

async function main(): Promise<void> {
  const origin = process.env.OLLAMA_ORIGIN ?? "http://127.0.0.1:11434";
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) throw new Error("OLLAMA_ORIGIN must be a loopback origin.");
  const [command, split, model = "", ...versions] = process.argv.slice(2);
  const limit = Number(process.env.LIMIT_PER_KIND ?? Infinity);
  const data = JSON.parse(readFileSync(join(PROMPT_SET, "dataset.json"), "utf8")) as PromptSet;
  const tasks = (["math", "actions", "code"] as const).flatMap((kind) => data.tasks.filter((task) => task.split === split && task.kind === kind).slice(0, limit));
  if (!tasks.length) throw new Error("Usage: prompt-set-run.ts <rewrite|answer|report> <dev|test> [model] [versions...]");
  const saved = readLines<Rewrite>(rewritesFile);
  const rewrites = new Map(saved.map((row) => [`${row.id}\n${row.draft}\n${row.editor}`, row]));
  const started = Date.now();

  if (command === "rewrite") {
    const editor = model + (process.env.EDITOR_TAG ?? "");
    const drafts = process.env.DRAFTS ? DRAFTS.filter((draft) => process.env.DRAFTS!.split(",").includes(draft)) : DRAFTS;
    const jobs = tasks.flatMap((task) => drafts.filter((draft) => task.drafts[draft] !== null && !rewrites.has(`${task.id}\n${draft}\n${editor}`)).map((draft) => ({ task, draft })));
    // One optimizer per worker: each refuses a second draft while it is busy.
    const editors = Array.from({ length: PARALLEL }, () => createOllamaPromptOptimizer({ baseUrl: origin, factModel: process.env.FACT_MODEL }));
    await pool(jobs, async ({ task, draft }, worker) => {
      const result = await editors[worker]!({ prompt: task.drafts[draft]! }, undefined, { model });
      if (result.notes.some((note) => /unavailable|usable rewrite/.test(note))) console.log(`${task.id} ${draft}: ${result.notes.join(" ")}`);
      appendFileSync(rewritesFile, `${JSON.stringify({ id: task.id, draft, editor, prompt: result.optimizedPrompt, asked: result.clarifyingQuestion !== null, question: result.clarifyingQuestion, source: result.source, notes: result.notes } satisfies Rewrite)}\n`);
    });
    console.log(`${jobs.length} drafts rewritten in ${((Date.now() - started) / 60_000).toFixed(1)} minutes`);
  } else if (command === "answer") {
    const known = readLines<Answer>(answersFile);
    const done = new Set(known.map((row) => `${row.id}\n${row.version}\n${row.model}\n${row.promptSha}`));
    // The same text gets the same answer, so a rewrite that changed nothing is not asked again.
    const byText = new Map(known.map((row) => [`${row.id}\n${row.model}\n${row.promptSha}`, row]));
    const jobs = tasks.flatMap((task) => versions.map((version) => ({ task, version, prompt: versionPrompt(task, version, rewrites) }))).filter((job): job is typeof job & { prompt: string } => job.prompt !== null && !done.has(`${job.task.id}\n${job.version}\n${model}\n${sha(job.task.system + job.prompt)}`));
    let asked = 0;
    await pool(jobs, async ({ task, version, prompt }) => {
      const promptSha = sha(task.system + prompt), same = byText.get(`${task.id}\n${model}\n${promptSha}`);
      let row: Answer;
      if (same) row = { ...same, version };
      else {
        const response = await fetch(`${origin}/api/chat`, { method: "POST", signal: AbortSignal.timeout(280_000), headers: { "content-type": "application/json" },
          body: JSON.stringify({ model, stream: false, think: false, keep_alive: "5m", options: { temperature: 0, seed: 1, num_ctx: 4096, num_predict: 1500 }, messages: [{ role: "system", content: task.system }, { role: "user", content: prompt }] }) });
        if (!response.ok) throw new Error(`Ollama answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
        const reply = await response.json() as { message: { content: string }; done_reason?: string };
        row = { id: task.id, version, model, promptSha, pass: await scoreAnswer(task, reply.message.content), cut: reply.done_reason === "length", answer: reply.message.content };
        byText.set(`${task.id}\n${model}\n${promptSha}`, row);
        asked++;
      }
      appendFileSync(answersFile, `${JSON.stringify(row)}\n`);
    });
    console.log(`${model}: ${jobs.length} versions, ${asked} new answers in ${((Date.now() - started) / 60_000).toFixed(1)} minutes`);
  } else if (command === "report") {
    const kindOf = new Map(tasks.map((task) => [task.id, task.kind]));
    const rows = readLines<Answer>(answersFile).filter((row) => {
      const task = tasks.find(({ id }) => id === row.id);
      const prompt = task && versionPrompt(task, row.version, rewrites);
      return prompt && sha(task.system + prompt) === row.promptSha;
    });
    for (const name of [...new Set(rows.map((row) => row.model))]) {
      const passes = new Map<string, Map<string, boolean>>();
      for (const row of rows) if (row.model === name) passes.set(row.version, (passes.get(row.version) ?? new Map<string, boolean>()).set(row.id, row.pass));
      console.log(`\n${name}`);
      for (const [version, own] of [...passes].sort(([a], [b]) => a.localeCompare(b))) {
        const share = (kind?: string) => { const list = [...own].filter(([id]) => !kind || kindOf.get(id) === kind); return list.length ? `${(100 * list.filter(([, pass]) => pass).length / list.length).toFixed(0)}% of ${list.length}` : "-"; };
        const draft = version.split("/").at(-1)!.replace(/^(care|told)-/, "");
        const against = draft === version ? (version === "clear" ? undefined : passes.get("clear")) : passes.get(draft);
        let change = "";
        if (against) {
          const both = [...own].filter(([id]) => against.has(id));
          const won = both.filter(([id, pass]) => pass && !against.get(id)).length, lost = both.filter(([id, pass]) => !pass && against.get(id)).length;
          change = `against ${draft === version ? "clear" : draft}: ${won} won, ${lost} lost, p ${mcnemarExact(won, lost).toFixed(3)}`;
        }
        console.log(`  ${version.padEnd(30)} all ${share().padEnd(12)} math ${share("math").padEnd(11)} actions ${share("actions").padEnd(11)} code ${share("code").padEnd(11)} ${change}`);
      }
    }
    for (const editor of [...new Set(saved.map((row) => row.editor))]) for (const draft of DRAFTS) {
      const own = saved.filter((row) => row.editor === editor && row.draft === draft && kindOf.has(row.id));
      if (own.length) console.log(`${editor} on ${draft}: asked ${own.filter((row) => row.asked).length}, changed ${own.filter((row) => row.prompt !== tasks.find(({ id }) => id === row.id)!.drafts[draft]).length}, fell back ${own.filter((row) => row.source === "baseline").length} of ${own.length}`);
    }
  } else throw new Error(`Unknown command ${command}.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
