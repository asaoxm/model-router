/** Checks an answer from the prompt-improvement test set. Generated code runs in a sandbox with no network and no access to files. */
import { spawn } from "node:child_process";
import type { PromptCheck, PromptTask } from "./prompt-set-data";

export function scoreNumber(answer: string, expected: number): boolean {
  const stated = [...answer.matchAll(/answer\s*:?\**\s*:?\s*([^\n]*)/gi)].at(-1)?.[1] ?? "";
  const numbers = (text: string) => (text.match(/-?\d[\d,]*(?:\.\d+)?/g) ?? []).map((value) => Number(value.replaceAll(",", "")));
  const value = numbers(stated).at(-1) ?? numbers(answer).at(-1);
  return value !== undefined && Math.abs(value - expected) < 1e-6;
}

const plain = (text: string) => text.toLowerCase().replace(/[\s,./\-_*^'"]/g, "");
function same(value: unknown, wanted: unknown): boolean {
  if (typeof value === "string" && typeof wanted === "string") return plain(value) === plain(wanted);
  if (Array.isArray(value) && Array.isArray(wanted)) return value.length === wanted.length && value.every((item, at) => same(item, wanted[at]));
  if (value && wanted && typeof value === "object" && typeof wanted === "object" && !Array.isArray(value) && !Array.isArray(wanted)) return fits(value as Record<string, unknown>, wanted as Record<string, unknown>);
  return value === wanted;
}
/** `wanted` lists the accepted values of each argument; "" among them means it may be left out. */
function fits(given: Record<string, unknown>, wanted: Record<string, unknown>): boolean {
  if (Object.keys(given).some((key) => !(key in wanted))) return false;
  return Object.entries(wanted).every(([key, accepted]) => {
    const options = Array.isArray(accepted) ? accepted : [accepted];
    return key in given ? options.some((option) => same(given[key], option)) : options.includes("");
  });
}

export function scoreCalls(answer: string, expected: readonly Record<string, unknown>[]): boolean {
  const start = answer.indexOf("["), end = answer.lastIndexOf("]");
  let calls: { name?: unknown; arguments?: unknown }[];
  try { calls = JSON.parse(start >= 0 && end > start ? answer.slice(start, end + 1) : answer) as typeof calls; } catch { return false; }
  if (!Array.isArray(calls) || calls.length !== expected.length) return false;
  const left = [...calls];
  return expected.every((entry) => {
    const [name, wanted] = Object.entries(entry)[0]!;
    const at = left.findIndex((call) => call && call.name === name && fits((call.arguments ?? {}) as Record<string, unknown>, wanted as Record<string, unknown>));
    if (at < 0) return false;
    left.splice(at, 1);
    return true;
  });
}

const HEADER = "from typing import *\nimport math, re, collections, itertools, functools, heapq, bisect, string, json, ast\nfrom collections import *\n";
export function codeProgram(answer: string, check: Extract<PromptCheck, { type: "tests" }>): string {
  const code = [...answer.matchAll(/```(?:python|py)?\s*\n([\s\S]*?)```/g)].map((match) => match[1]).join("\n\n") || answer;
  // A model may answer with LeetCode's class; the function inside counts.
  const find = `_f = globals().get(${JSON.stringify(check.name)}) or getattr(Solution(), ${JSON.stringify(check.name)})\n`;
  const tests = check.code ? `${check.code}\ncheck(_f)\n`
    : `def _read(text):\n    try: return json.loads(text)\n    except Exception: return ast.literal_eval(text)\nfor _in, _out in json.loads(${JSON.stringify(JSON.stringify(check.cases.map(({ input, output }) => [input, output])))}):\n    _got = _f(*[_read(line) for line in _in.split("\\n") if line.strip()])\n    _got = json.loads(json.dumps(_got))\n    assert _got == _read(_out)\n`;
  return `${HEADER}${code}\n\n${find}${tests}\nprint("ALL-TESTS-PASSED")\n`;
}

export function runSandboxed(program: string, seconds = 8): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn("bwrap", ["--ro-bind", "/usr", "/usr", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--unshare-all", "--die-with-parent", "--clearenv", "--chdir", "/tmp",
      "/usr/bin/prlimit", "--as=1073741824", `--cpu=${seconds}`, "--nproc=64", "--fsize=1000000", "/usr/bin/python3", "-I", "-"], { stdio: ["pipe", "pipe", "ignore"], timeout: seconds * 1500, killSignal: "SIGKILL" });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => { output = (output + chunk.toString()).slice(-4_000); });
    child.stdin.on("error", () => undefined);
    child.on("error", () => resolve(false));
    child.on("close", (status) => resolve(status === 0 && output.trimEnd().endsWith("ALL-TESTS-PASSED")));
    child.stdin.end(program);
  });
}

export async function scoreAnswer(task: Pick<PromptTask, "check">, answer: string): Promise<boolean> {
  if (task.check.type === "number") return scoreNumber(answer, task.check.expected);
  if (task.check.type === "calls") return scoreCalls(answer, task.check.expected);
  return runSandboxed(codeProgram(answer, task.check));
}
