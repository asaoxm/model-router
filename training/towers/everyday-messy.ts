/**
 * The everyday requests of everyday-gaps.ts with typos and small talk: does the app still ask only when a detail is missing,
 * and how much does tidying first help? `final` was run once.
 *
 *   OLLAMA_ORIGIN=http://127.0.0.1:11435 npx tsx training/towers/everyday-messy.ts dev|final <output.jsonl>
 */
import { writeFileSync } from "node:fs";
import { createOllamaPromptOptimizer, TRAINED_MODEL } from "../../server/adapters/ollama-optimizer";
import { everydayDraft, readTasks } from "./everyday-gaps";
import { messyDraft } from "./prompt-set-data";
import { sentences } from "./prompt-train-data";

const [split, output] = process.argv.slice(2);
if ((split !== "dev" && split !== "final") || !output) throw new Error("Usage: everyday-messy.ts dev|final <output.jsonl>");
const jobs = readTasks().filter((task) => task.split === split).flatMap((task) => (["complete", "missing"] as const).map((kind) => ({ id: task.id, kind, needs: task.needs, draft: messyDraft(sentences(everydayDraft(task, kind)), "", task.id) })));
const rows: (typeof jobs[number] & { first: string | null; question: string | null; rewrite: string | null })[] = [];
await Promise.all([0, 1, 2, 3].map(async () => {
  // The first check's own answer is what the app showed before it tidied drafts first.
  let first: string | null | undefined;
  const fetchImpl: typeof fetch = async (url, init) => {
    const reply = await fetch(url, init), { message } = await reply.clone().json() as { message?: { content: string } };
    if (first === undefined && message) { const { answerable, clarifyingQuestion } = JSON.parse(message.content) as { answerable?: boolean; clarifyingQuestion?: string | null }; first = answerable === false ? clarifyingQuestion ?? "?" : null; }
    return reply;
  };
  const optimize = createOllamaPromptOptimizer({ baseUrl: process.env.OLLAMA_ORIGIN ?? "http://127.0.0.1:11434", fetchImpl });
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    first = undefined;
    const result = await optimize({ prompt: job.draft }, undefined, { model: TRAINED_MODEL }), question = result.clarifyingQuestion ?? null;
    rows.push({ ...job, first: first ?? null, question, rewrite: question ? null : result.optimizedPrompt });
  }
}));
rows.sort((a, b) => a.id.localeCompare(b.id) || a.kind.localeCompare(b.kind));
writeFileSync(output, rows.map((row) => `${JSON.stringify(row)}\n`).join(""));
for (const kind of ["complete", "missing"]) { const own = rows.filter((row) => row.kind === kind); console.log(kind, "asked", own.filter(({ question }) => question).length, "of", own.length, "| by the first check alone", own.filter((row) => row.first).length); }
