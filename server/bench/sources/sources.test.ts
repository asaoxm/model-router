import { describe, expect, it } from "vitest";
import { BUILTIN_TASKS, builtinSuite } from "./builtin";
import { parseCsv, parseJsonl, parseUpload, detectFormat } from "./parse";
import { HF_VIEWER_HOST, HF_REGISTRY, registryEntry, sampleHuggingFace } from "./huggingface";
import { taskSchema } from "../core/schemas";

describe("built-in suite", () => {
  it("has 60 tasks, 10 in each category, all schema-valid with a scorer", () => {
    const { suite, tasks } = builtinSuite(1);
    expect(suite.taskCount).toBe(60);
    expect(tasks).toHaveLength(60);
    expect(new Set(tasks.map((task) => task.id)).size).toBe(60);
    for (const task of tasks) expect(() => taskSchema.parse(task)).not.toThrow();
    const counts = new Map<string, number>();
    for (const task of tasks) counts.set(task.category, (counts.get(task.category) ?? 0) + 1);
    expect([...counts.values()]).toEqual([10, 10, 10, 10, 10, 10]);
    expect(BUILTIN_TASKS.every((task) => task.scorer.kind !== "none")).toBe(true);
  });

  it("is deterministic apart from creation time", () => {
    expect(builtinSuite(1).suite.contentHash).toBe(builtinSuite(999).suite.contentHash);
  });
});

describe("JSONL upload", () => {
  it("parses prompts and messages rows", () => {
    const text = [
      JSON.stringify({ prompt: "2+2", expected: 4, scorer: { kind: "numeric" } }),
      JSON.stringify({ messages: [{ role: "user", content: "hi" }], category: "general" }),
    ].join("\n");
    const result = parseJsonl(text);
    expect(result.errors).toEqual([]);
    expect(result.tasks).toHaveLength(2);
    expect(result.tasks[0]!.messages[0]!.content).toBe("2+2");
    expect(result.tasks[1]!.scorer).toEqual({ kind: "none" });
  });

  it("reports line numbers and keeps going", () => {
    const result = parseJsonl(['{"prompt":"ok"}', "not json", "{}"].join("\n"));
    expect(result.tasks).toHaveLength(1);
    expect(result.errors).toEqual([
      { line: 2, message: "Not valid JSON." },
      { line: 3, message: "Add a prompt or messages field." },
    ]);
  });

  it("enforces the task cap and byte limit", () => {
    const many = Array.from({ length: 5 }, (_, i) => JSON.stringify({ prompt: `q${i}` })).join("\n");
    const capped = parseJsonl(many, { maxTasks: 2 });
    expect(capped.tasks).toHaveLength(2);
    expect(capped.ignored).toBe(3);
    const oversized = parseJsonl("x".repeat(20), { maxBytes: 10 });
    expect(oversized.tasks).toHaveLength(0);
    expect(oversized.errors[0]!.message).toContain("limit");
  });
});

describe("CSV upload", () => {
  it("handles quoted commas, escaped quotes and embedded newlines", () => {
    const text = [
      "prompt,expected,scorer",
      '"Add 1,000 and 2",1002,numeric',
      '"Say ""hi""","hi","exact"',
      '"line one\nline two",ok,contains:line',
    ].join("\n");
    const result = parseCsv(text);
    expect(result.errors).toEqual([]);
    expect(result.tasks[0]!.messages[0]!.content).toBe("Add 1,000 and 2");
    expect(result.tasks[0]!.expected).toBe(1002);
    expect(result.tasks[1]!.expected).toBe("hi");
    expect(result.tasks[2]!.scorer).toMatchObject({ kind: "contains", value: "line" });
  });

  it("requires a prompt or messages column", () => {
    expect(parseCsv("a,b\n1,2").errors[0]!.message).toContain("prompt or messages");
  });

  it("detects format from the filename or content", () => {
    expect(detectFormat("tasks.csv", "x")).toBe("csv");
    expect(detectFormat("tasks.jsonl", "x")).toBe("jsonl");
    expect(detectFormat(undefined, '{"prompt":"x"}')).toBe("jsonl");
    expect(detectFormat(undefined, "prompt\nx")).toBe("csv");
    expect(parseUpload("prompt\nhello", "csv").tasks).toHaveLength(1);
  });
});

describe("Hugging Face sampling", () => {
  const entry = registryEntry("gsm8k")!;

  function fakeFetch(calls: { offset: number; length: number; url: string }[]): typeof fetch {
    return (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      calls.push({ offset: Number(url.searchParams.get("offset")), length: Number(url.searchParams.get("length")), url: String(input) });
      const offset = Number(url.searchParams.get("offset"));
      const length = Number(url.searchParams.get("length"));
      return new Response(
        JSON.stringify({
          num_rows_total: 1_000,
          rows: Array.from({ length }, (_, i) => ({ row_idx: offset + i, row: { question: `q${offset + i}`, answer: `#### ${offset + i}` } })),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;
  }

  it("never requests more than 100 rows and caps at 500", async () => {
    const calls: { offset: number; length: number; url: string }[] = [];
    const result = await sampleHuggingFace({ entry, limit: 900, seed: 1, fetchImpl: fakeFetch(calls), delay: async () => {} });
    expect(result.tasks).toHaveLength(500);
    expect(Math.max(...calls.map((call) => call.length))).toBeLessThanOrEqual(100);
    expect(calls.length).toBeLessThanOrEqual(6);
    expect(calls.every((call) => call.url.startsWith(HF_VIEWER_HOST))).toBe(true);
  });

  it("uses reproducible seeded offsets", async () => {
    const first: { offset: number; length: number; url: string }[] = [];
    const second: { offset: number; length: number; url: string }[] = [];
    const a = await sampleHuggingFace({ entry, limit: 250, seed: 42, fetchImpl: fakeFetch(first), delay: async () => {} });
    const b = await sampleHuggingFace({ entry, limit: 250, seed: 42, fetchImpl: fakeFetch(second), delay: async () => {} });
    expect(a.offsets).toEqual(b.offsets);
    expect(a.offsets.length).toBeGreaterThan(1);
  });

  it("maps multiple-choice rows to letters", async () => {
    const mmlu = registryEntry("mmlu")!;
    const fetcher = (async () =>
      new Response(
        JSON.stringify({
          num_rows_total: 4,
          rows: [
            { row_idx: 0, row: { question: "Pick A", choices: ["alpha", "beta"], answer: 1 } },
            { row_idx: 1, row: { question: "Pick B", choices: ["alpha", "beta"], answer: 0 } },
          ],
        }),
        { status: 200 },
      )) as typeof fetch;
    const result = await sampleHuggingFace({ entry: mmlu, limit: 100, fetchImpl: fetcher, delay: async () => {} });
    expect(result.tasks[0]!.expected).toBe("B");
    expect(result.tasks[0]!.messages[0]!.content).toContain("(B) beta");
  });

  it("explains a gated dataset instead of retrying", async () => {
    const fetcher = (async () => new Response("{}", { status: 401 })) as typeof fetch;
    const result = await sampleHuggingFace({ entry, limit: 100, fetchImpl: fetcher, delay: async () => {} });
    expect(result.tasks).toHaveLength(0);
    expect(result.error).toContain("gated");
    expect(result.error).toContain("token");
  });

  it("only exposes the four allowlisted registry entries", () => {
    expect(HF_REGISTRY.map((item) => item.key)).toEqual(["gsm8k", "mmlu", "arc", "humaneval"]);
    expect(HF_VIEWER_HOST).toBe("https://datasets-server.huggingface.co");
  });
});
