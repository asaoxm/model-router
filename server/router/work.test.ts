import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { guessWork, type WorkKind } from "./work";

const cases = readFileSync("fixtures/recommend-cases.jsonl", "utf8").trim().split("\n")
  .map((line) => JSON.parse(line) as { id: string; split: "dev" | "final"; work: WorkKind; prompt: string });

describe("guessing the kind of work", () => {
  it.each(cases.filter(({ split }) => split === "dev"))("$id is $work", ({ prompt, work }) => {
    expect(guessWork(prompt)).toBe(work);
  });

  it("keeps a pasted snippet in the chat but sends a long bug report to an agent", () => {
    expect(guessWork("Fix this:\n```js\nlet x = ;\n```")).toBe("chat");
    expect(guessWork("Steps to reproduce: open `src/app.ts` and run it twice. Expected behavior: no crash.")).toBe("agent");
  });

  it("stays fast on long text", () => {
    const started = performance.now();
    guessWork("write the my our a ".repeat(3_000));
    guessWork("`a".repeat(20_000));
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
