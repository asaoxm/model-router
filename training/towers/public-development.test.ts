import { describe, expect, it } from "vitest";
import { mapPublicRow, scorePublicDevelopment } from "./public-development";

describe("public development task adapters", () => {
  it("uses the published final numeric answer and scores only an answer-equivalent number", () => {
    const task = mapPublicRow("gsm8k", 14, {
      question: "What is negative twelve hundred and one half?",
      answer: "The intermediate result was 1200.\n#### -1,200.5",
    }, [])!;
    expect(task.family).toBe(task.id);
    expect(task.prompt).not.toContain("1200");
    expect(scorePublicDevelopment(task, "-1200.50")).toBe(1);
    expect(scorePublicDevelopment(task, "-1,200.5")).toBe(1);
    expect(scorePublicDevelopment(task, "It is -1200.5")).toBe(0);
    expect(mapPublicRow("gsm8k", 15, { question: "Count the items.", answer: "No final marker 3" }, [])).toBeNull();
  });

  it("keeps banking option placement deterministic and groups prompts by the original intent", () => {
    const labels = ["postage", "lost card", "refund", "cash transfer", "change address"];
    const source = { text: "I misplaced my card.", label: 1 };
    const task = mapPublicRow("banking77", 5, source, labels)!;
    expect(task).toEqual(mapPublicRow("banking77", 5, source, labels));
    expect(task.family).toBe(mapPublicRow("banking77", 12, source, labels)?.family);
    if (task.scorer.kind !== "exact") throw new Error("Expected a choice task.");
    expect(task.prompt).toContain(`${task.scorer.expected}. lost card`);
    expect(scorePublicDevelopment(task, task.scorer.expected)).toBe(1);
    expect(scorePublicDevelopment(task, "lost card")).toBe(0);
  });

  it("scores normalized extractive spans and excludes ungrounded references or sensitive text", () => {
    const task = mapPublicRow("squad", 3, {
      title: "River routes", context: "The Rio Azul is the longest river in the district.",
      question: "Which river is longest?", answers: { text: ["The Rio Azul", "Red river"] },
    }, [])!;
    expect(scorePublicDevelopment(task, "RIO AZUL.")).toBe(1);
    expect(scorePublicDevelopment(task, "Red river")).toBe(0);
    expect(scorePublicDevelopment(task, "The answer is Rio Azul.")).toBe(0);
    expect(mapPublicRow("banking77", 20, { text: "Email owner@example.com", label: 0 }, ["a", "b", "c", "d"])).toBeNull();
  });
});
