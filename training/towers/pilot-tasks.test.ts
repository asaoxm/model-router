import { describe, expect, it } from "vitest";
import { PILOT_CATEGORIES, pilotTasks, scorePilotAnswer } from "./pilot-tasks";

describe("authored RouterLM pilot", () => {
  it("keeps whole prompt families in one split and reserves test families", () => {
    expect(new Set(pilotTasks.map(({ id }) => id)).size).toBe(60);
    expect(new Set(pilotTasks.map(({ prompt }) => prompt)).size).toBe(60);
    const membership = new Map<string, string>();
    for (const { family, split } of pilotTasks) {
      expect(membership.get(family) ?? split).toBe(split);
      membership.set(family, split);
    }
    expect(membership.size).toBe(30);
    for (const category of PILOT_CATEGORIES) {
      const tasks = pilotTasks.filter((task) => task.category === category);
      expect(tasks.filter(({ split }) => split === "train")).toHaveLength(6);
      expect(tasks.filter(({ split }) => split === "development")).toHaveLength(2);
      expect(tasks.filter(({ split }) => split === "test")).toHaveLength(2);
    }
  });

  it("scores exact numeric and structured responses using the authored targets", () => {
    const numeric = pilotTasks.find(({ scorer }) => scorer.kind === "numeric")!;
    const json = pilotTasks.find(({ scorer }) => scorer.kind === "json")!;
    if (numeric.scorer.kind !== "numeric" || json.scorer.kind !== "json") throw new Error("Missing pilot scorers.");
    expect(scorePilotAnswer(numeric, String(numeric.scorer.expected))).toBe(1);
    expect(scorePilotAnswer(numeric, `The result is ${numeric.scorer.expected}.`)).toBe(0);
    expect(scorePilotAnswer(json, JSON.stringify(json.scorer.expected))).toBe(1);
    expect(scorePilotAnswer(json, `\`\`\`json\n${JSON.stringify(json.scorer.expected)}\n\`\`\``)).toBe(0);
  });
});
