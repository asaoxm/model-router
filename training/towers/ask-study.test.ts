import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { codeTask, cutDetail, describe as description, everydayRequest, readSignatures, signatureLine, splitOf, type MbppRow } from "./ask-study-data";
import { compare, neverAsks, passesOf, sentPrompt, type Match, type Text } from "./ask-study-run";
import { REWRITE_SYSTEM } from "../../server/adapters/ollama-optimizer";

const row: MbppRow = {
  task_id: 743, prompt: "Write a function to rotate a given list by specified number of items to the right direction. https://www.geeksforgeeks.org/python-program-right-rotate-list-n/",
  code: "def rotate_right(list, m):\n  return list[-m:] + list[:-m]", test_imports: [],
  test_list: ["assert rotate_right([1, 2, 3],1)==[3, 1, 2]", "assert rotate_right([1, 2, 3],2)==[2, 3, 1]"],
};
const gap = { id: 743, cut: " to the right direction", put: "", tell: "Rotate it to the right." };

describe("ask study tasks", () => {
  it("cuts one detail and removes links and names that give it away", () => {
    const [signature] = readSignatures([row]), task = codeTask(row, gap, signature!);
    expect(cutDetail(description(row.prompt), gap)).toBe("Write a function to rotate a given list by specified number of items.");
    expect(signatureLine(signature!)).toBe("def solve(a: list, b: int) -> list");
    expect(task.draft).not.toMatch(/right|geeks/);
    expect(task.system).not.toContain("right");
    expect(task.check).toMatchObject({ name: "solve", code: expect.stringContaining("assert candidate([1, 2, 3],1)==[3, 1, 2]") as string });
    expect(codeTask(row, gap, signature!)).toEqual(task);
  });

  it("reads types without running the tests", () => {
    const signatures = readSignatures([
      { ...row, code: "def f(a):\n  pass", test_list: ["assert f('x')", "assert not f('y')"] },
      { ...row, code: "def f(a):\n  pass", test_list: ["assert f('x')==None", "assert f(2)=='b'"] },
      { ...row, code: "def f(a):\n  pass", test_list: ["assert math.isclose(f(open('/etc/passwd')), 1.5, rel_tol=0.1)"] },
    ]);
    expect(signatures.map(signatureLine)).toEqual(["def solve(a: str) -> bool", "def solve(a: int | str) -> None | str", "def solve(a) -> float"]);
  });

  it("refuses a cut that is not there exactly once, and splits tasks the same way every time", () => {
    expect(() => cutDetail("Sort a list.", gap)).toThrow("743");
    expect(splitOf("mbpp/743")).toBe(splitOf("mbpp/743"));
    expect(new Set(Array.from({ length: 40 }, (_, at) => splitOf(`mbpp/${at}`)))).toEqual(new Set(["dev", "final"]));
  });

  it("gives a vague request one wish per detail, and skips clear ones", () => {
    const value = { category: "Travel", task: "Plan a trip.", vague: true, missing_details: [{ description: "Length", importance: "3", inquiry: "How long?", options: ["3 days", "1 week"] }] };
    const request = everydayRequest(value)!;
    expect(["3 days", "1 week"]).toContain(request.details[0]!.want);
    expect(everydayRequest(value)).toEqual(request);
    expect(everydayRequest({ ...value, vague: false })).toBeNull();
  });
});

describe("ask study versions", () => {
  const task = { id: "t", draft: "Rotate a list.", detail: "To the right." };
  const texts = new Map<string, Text>([["t\nask:stock", { id: "t", version: "ask:stock", kind: "question", text: "Which way?", notes: [] }], ["t\nreword:stock", { id: "t", version: "reword:stock", kind: "reword", text: "Please rotate a list.", notes: [] }]]);
  const match = (fact: number) => new Map<string, Match>([["t\nask:stock", { id: "t", version: "ask:stock", matcher: "m", fact }]]);

  it("gives the detail only after a question about it", () => {
    expect(sentPrompt(task, "ask:stock", texts, match(1))).toContain("To the right.");
    expect(sentPrompt(task, "ask:stock", texts, match(0))).toBe("Rotate a list.");
    expect(sentPrompt(task, "ask:stock", texts, new Map())).toBeNull();
  });

  it("never gives the detail to the draft or the rewrite", () => {
    expect(sentPrompt(task, "written", texts, match(1))).toBe("Rotate a list.");
    expect(sentPrompt(task, "reword:stock", texts, match(1))).toBe("Please rotate a list.");
    expect(sentPrompt(task, "told", texts, match(1))).toBe("Rotate a list.\nTo the right.");
  });

  it("finds the answer of every task when another matcher disagrees", () => {
    const full = { ...task, system: "s" }, sha = (prompt: string) => createHash("sha256").update(full.system + prompt).digest("hex");
    const told = { id: "t", promptSha: sha("Rotate a list.\nTo the right."), pass: true, cut: false }, written = { id: "t", promptSha: sha("Rotate a list."), pass: false, cut: true };
    const answers = [{ ...told, version: "told" }, { ...written, version: "written" }, { ...told, version: "ask:stock" }];
    expect(passesOf(answers, [full], texts, match(1)).get("ask:stock")).toEqual(new Map([["t", true]]));
    expect(passesOf(answers, [full], texts, match(0)).get("ask:stock")).toEqual(new Map([["t", false]]));
    expect(passesOf(answers, [full], texts, match(0), "cut").get("ask:stock")).toEqual(new Map([["t", true]]));
  });

  it("answers the optimizer's checks with no, and lets the rewrite through", async () => {
    const sent: string[] = [];
    const send = neverAsks(((_url: string, init: RequestInit) => { sent.push(String(init.body)); return Promise.resolve(new Response("real")); }) as typeof fetch);
    const call = (system: string, format: unknown) => send("http://127.0.0.1:1/api/chat", { body: JSON.stringify({ messages: [{ content: system }], format }) });
    expect(JSON.stringify(await (await call("gate", { onlyTheUserKnows: 1 })).json())).toContain("true");
    expect(JSON.stringify(await (await call("fact", { unstated: 1 })).json())).toContain("null");
    expect(sent).toEqual([]);
    expect(await (await call(REWRITE_SYSTEM, {})).text()).toBe("real");
  });

  it("compares only tasks that both versions have", () => {
    const result = compare(new Map([["a", true], ["b", true], ["c", false], ["d", true]]), new Map([["a", false], ["b", true], ["c", true]]));
    expect(result).toMatchObject({ won: 1, lost: 1, p: 1, points: 0 });
  });
});
