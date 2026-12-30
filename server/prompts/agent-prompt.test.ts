import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { agentPrompt, withAnswer } from "./agent-prompt";

const lines = (path: string) => readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, string>);
const drafts = [
  ...lines("fixtures/recommend-cases.jsonl").map((row) => row.prompt!), ...lines("fixtures/router-prompts.jsonl").map((row) => row.text!),
  ...lines("fixtures/everyday-gaps.jsonl").map((row) => row.full!), ...lines("fixtures/vague-prompts.jsonl").map((row) => row.prompt!),
];

describe("agent prompts", () => {
  it("keeps every word, number, name, quote and limit of every draft we have", () => {
    const words = (text: string) => text.split(/\s+/).filter(Boolean);
    for (const prompt of drafts) for (const planFirst of [false, true]) {
      const [first] = agentPrompt({ prompt, planFirst });
      const given = new Map<string, number>();
      for (const word of words(first)) given.set(word, (given.get(word) ?? 0) + 1);
      for (const word of words(prompt)) {
        expect(given.get(word) ?? 0, `"${word}" in ${prompt}`).toBeGreaterThan(0);
        given.set(word, given.get(word)! - 1);
      }
    }
  });

  it("separates goal and limits, and leaves out what the user did not say", () => {
    const [text] = agentPrompt({ prompt: "Add dark mode to the site. Follow the system setting. Do not add a library." });
    expect(text).toContain("## Goal\nAdd dark mode to the site. Follow the system setting.\n\n## Limits\n- Do not add a library.");
    expect(text).not.toMatch(/## (?:Where|Done when)/);
    expect(agentPrompt({ prompt: "Fix it.", place: "src/auth", check: "Refreshing keeps me signed in." })[0])
      .toContain("## Where\nsrc/auth\n\n## Done when\nRefreshing keeps me signed in.");
  });

  it("keeps pasted code in one piece", () => {
    const prompt = "Fix this. Do not rename it.\n```js\nlet a = 1;\n\nlet b = a.B;\n```";
    expect(agentPrompt({ prompt })[0]).toContain(prompt);
  });

  it("asks for a plan first and gives the messages that follow", () => {
    const messages = agentPrompt({ prompt: "Move the API to gRPC.", planFirst: true });
    expect(messages).toHaveLength(3);
    expect(messages[0]).toContain("Do not change any file until I agree.");
  });

  it("adds an answer below the draft", () => {
    expect(withAnswer("Tell the team the new time. ", "What is the new time?", " 3 pm ")).toBe("Tell the team the new time.\n\nMore detail: What is the new time? 3 pm");
  });
});
