import { describe, expect, it } from "vitest";
import { judgePrompt, yesShare } from "./agent-judge";

describe("agent judge", () => {
  it("turns the listed first words into one chance", () => {
    expect(yesShare([{ token: "Yes", logprob: Math.log(0.6) }, { token: " no", logprob: Math.log(0.2) }, { token: "Maybe", logprob: Math.log(0.2) }])).toBeCloseTo(0.75);
    expect(yesShare([{ token: "Maybe", logprob: 0 }])).toBeNull();
  });

  it("shows the issue, the last steps and the change, and never the outcome", () => {
    const run = { whole: "diff --git a/a.py b/a.py", last: [{ think: "", command: "pytest", output: "2 passed", size: 8, failed: false }], pass: 1 };
    const prompt = judgePrompt("The list is empty", run, "direct");
    for (const part of ["The list is empty", "$ pytest\n2 passed", "diff --git a/a.py", "Yes or No"]) expect(prompt).toContain(part);
    expect(prompt).not.toContain("\"pass\"");
    expect(judgePrompt("x", { whole: " ", last: [] }, "direct")).toContain("no change was submitted");
  });
});
