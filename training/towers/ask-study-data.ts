/**
 * Tasks for the study "ask or reword" (docs/study-plan.md): drafts that lack one needed detail, with answers that code can check.
 *   maths     the second maths test (prompt-gap-set.ts), GSM8K test questions, MIT
 *   code      sanitized MBPP, CC BY 4.0, with one detail cut by hand (ask-study-gaps.jsonl)
 *   everyday  vague requests from IN3's test part, Apache 2.0, for people to judge later
 *
 *   npx tsx training/towers/ask-study-data.ts
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { GapTask } from "./prompt-gap-set";
import { messyDraft, seeded, type PromptCheck } from "./prompt-set-data";
import { codeProgram, runSandboxed } from "./prompt-set-score";
import { sentences } from "./prompt-train-data";

export const ASK_STUDY = "training/data/exports/ask-study";
export type Split = "dev" | "final";
export interface AskTask {
  id: string; set: "maths" | "code"; split: Split;
  /** What the user typed: messy, with one needed detail gone. */
  draft: string;
  /** What the user says when asked about it. */
  detail: string;
  /** Sent the same way with every version. */
  system: string; check: PromptCheck;
}
export interface EverydayRequest { id: string; category: string; draft: string; details: { about: string; importance: string; want: string }[] }
export interface CodeGap { id: number; cut: string; put: string; tell: string }

const SOURCES = {
  gsm8k: "/mnt/d/router-data/gsm8k-test/test.jsonl",
  mbpp: "/mnt/d/router-data/mbpp-sanitized/sanitized-mbpp.json",
  in3: "/mnt/d/router-data/in3/test.jsonl",
};
const HASHES = {
  mbpp: "ca95deaa9a01ef0a6f439f88bcf0dd3db3563d22f22aad6cae04ebb9a8d8c8e9",
  in3: "5e3350a273672d4a733f868cf9eab11b7c7ac3488e86d217af32197f279ee8d8",
};
const hash = (text: string | Buffer) => createHash("sha256").update(text).digest("hex");
const byHash = (id: string) => hash(`ask-study.v1:${id}`);
export const splitOf = (id: string): Split => parseInt(byHash(id).slice(0, 4), 16) % 3 ? "final" : "dev";
const readLines = <T>(file: string): T[] => readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as T);

const mbppRow = z.object({ task_id: z.number(), prompt: z.string(), code: z.string(), test_imports: z.array(z.string()), test_list: z.array(z.string()).min(1) });
export type MbppRow = z.infer<typeof mbppRow>;

/** The description without its web links, which name the task. */
export const describe = (prompt: string) => prompt.replace(/\s*(?:https?:\/\/\S+|\S*geeksforgeeks\.org\S*)/g, "").trim();

export function cutDetail(text: string, gap: CodeGap): string {
  if (text.split(gap.cut).length !== 2) throw new Error(`The cut text of ${gap.id} must be in the description exactly once.`);
  return text.replace(gap.cut, () => gap.put).replace(/\s+/g, " ").replace(/\s+([.,])/g, "$1").trim();
}

/** Reads the tests without running them: the name of the function, and the types of its inputs and result. */
const READ_TESTS = `
import ast, json, sys
def kind(node):
    try: return type(ast.literal_eval(node)).__name__.replace("NoneType", "None")
    except Exception: return None
def join(kinds): return None if not kinds or None in kinds else " | ".join(sorted(set(kinds)))
out = []
for tests, names in json.load(sys.stdin):
    trees = [ast.parse(t) for t in tests]
    calls = [n for t in trees for n in ast.walk(t) if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id in names]
    name = calls[0].func.id
    calls = [c for c in calls if c.func.id == name]
    size = len(calls[0].args)
    given = []
    for tree in trees:
        test = tree.body[0].test
        if isinstance(test, ast.UnaryOp): test = test.operand
        if test in calls: given.append("bool")
        elif isinstance(test, ast.Compare) and test.left in calls: given.append(kind(test.comparators[0]))
        elif isinstance(test, ast.Call) and getattr(test.func, "attr", "") == "isclose": given.append("float")
        else: given.append(None)
    same = all(len(c.args) == size and not c.keywords for c in calls)
    out.append({"name": name, "inputs": [join([kind(c.args[i]) for c in calls]) for i in range(size)] if same else None, "result": join(given)})
json.dump(out, sys.stdout)
`;
export interface Signature { name: string; inputs: (string | null)[] | null; result: string | null }
export function readSignatures(rows: readonly MbppRow[]): Signature[] {
  const input = JSON.stringify(rows.map((row) => [row.test_list, [...row.code.matchAll(/^def\s+(\w+)/gm)].map((match) => match[1])]));
  const run = spawnSync("python3", ["-I", "-c", READ_TESTS], { input, encoding: "utf8", maxBuffer: 1e8 });
  if (run.status !== 0) throw new Error(run.stderr);
  return JSON.parse(run.stdout) as Signature[];
}

/** The function gets a neutral name: MBPP's own often gives the detail away, as in rotate_right. */
export const signatureLine = ({ inputs, result }: Signature) =>
  `def solve(${inputs!.map((type, at) => "abcdefgh"[at]! + (type ? `: ${type}` : "")).join(", ")})${result ? ` -> ${result}` : ""}`;

export function codeTask(row: MbppRow, gap: CodeGap, signature: Signature): AskTask {
  const id = `mbpp/${row.task_id}`;
  const tests = row.test_list.map((test) => `    ${test.replace(new RegExp(`\\b${signature.name}\\b`, "g"), "candidate")}`);
  return {
    id, set: "code", split: splitOf(id), detail: gap.tell,
    draft: messyDraft(sentences(cutDetail(describe(row.prompt), gap)), "", id),
    system: `Write Python for what the user asks. Reply with one \`\`\`python code block that defines this function, with no example calls: ${signatureLine(signature)}`,
    check: { type: "tests", name: "solve", code: [...row.test_imports, "def check(candidate):", ...tests].join("\n"), cases: [] },
  };
}

export function mathsTask(task: GapTask, answer: string): AskTask {
  return {
    id: task.id, set: "maths", split: task.split, draft: task.incomplete, detail: task.omitted,
    system: "Answer the user's question. End with one line in the form \"Answer: <number>\".",
    check: { type: "number", expected: Number(answer.split("####")[1]!.replaceAll(",", "").trim()) },
  };
}

const in3Row = z.object({ category: z.string(), task: z.string(), vague: z.boolean(), missing_details: z.array(z.object({ description: z.string(), importance: z.string(), inquiry: z.string(), options: z.array(z.string()) })).nullish() });
/** A vague request, with one wish picked at random for every detail that IN3 says is missing. */
export function everydayRequest(value: unknown): EverydayRequest | null {
  const row = in3Row.parse(value), id = `in3/${byHash(row.task).slice(0, 10)}`, random = seeded(`ask-study:${id}`);
  const details = (row.missing_details ?? []).filter(({ options }) => options.length > 1)
    .map(({ description, importance, options }) => ({ about: description, importance, want: options[Math.floor(random() * options.length)]! }));
  return row.vague && details.length ? { id, category: row.category, draft: row.task.trim(), details } : null;
}

async function main(): Promise<void> {
  const mbpp = readFileSync(SOURCES.mbpp), in3 = readFileSync(SOURCES.in3);
  if (hash(mbpp) !== HASHES.mbpp || hash(in3) !== HASHES.in3) throw new Error("A source file changed.");
  const answers = readLines<{ answer: string }>(SOURCES.gsm8k);
  const maths = (JSON.parse(readFileSync("training/data/exports/prompt-gap-set/tasks.json", "utf8")) as GapTask[]).map((task) => mathsTask(task, answers[Number(task.id.split("/")[1])]!.answer));
  const rows = new Map(z.array(mbppRow).parse(JSON.parse(mbpp.toString("utf8"))).map((row) => [row.task_id, row]));
  const gaps = readLines<CodeGap>(fileURLToPath(new URL("ask-study-gaps.jsonl", import.meta.url)));
  const picked = gaps.map(({ id }) => rows.get(id)!), signatures = readSignatures(picked);
  const code: AskTask[] = [], dropped: string[] = [];
  await Promise.all(Array.from({ length: 6 }, async (_, worker) => {
    for (let at = worker; at < gaps.length; at += 6) {
      const row = picked[at]!, signature = signatures[at]!;
      if (!signature.inputs) { dropped.push(`${row.task_id}: calls differ`); continue; }
      const task = codeTask(row, gaps[at]!, signature);
      const own = `${row.code}\nsolve = ${signature.name}\n`;
      if (task.check.type === "tests" && await runSandboxed(codeProgram(own, task.check))) code.push(task);
      else dropped.push(`${row.task_id}: MBPP's own solution fails`);
    }
  }));
  code.sort((a, b) => byHash(a.id).localeCompare(byHash(b.id)));
  const everyday = in3.toString("utf8").split("\n").filter(Boolean).flatMap((line) => everydayRequest(JSON.parse(line)) ?? []);
  const body = JSON.stringify([...maths, ...code]);
  mkdirSync(ASK_STUDY, { recursive: true });
  writeFileSync(join(ASK_STUDY, "tasks.json"), body);
  writeFileSync(join(ASK_STUDY, "everyday.json"), JSON.stringify(everyday.sort((a, b) => a.id.localeCompare(b.id)).slice(0, 40), null, 1));
  for (const [name, tasks] of [["maths", maths], ["code", code]] as const) console.log(name, "dev", tasks.filter(({ split }) => split === "dev").length, "final", tasks.filter(({ split }) => split === "final").length);
  console.log("dropped", dropped, "everyday", Math.min(40, everyday.length), "of", everyday.length, "sha256", hash(body));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
