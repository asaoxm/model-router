import { describe, expect, it } from "vitest";
import { COLLECTION_SAMPLE_PROVENANCE, collectionSample } from "./collection-sample";
import { panelTasks } from "./panel-tasks";
import { PILOT_CATEGORIES, pilotTasks, scorePilotAnswer } from "./pilot-tasks";

describe("collection smoke sample", () => {
  it("uses four original, single-family tasks per category", () => {
    expect(COLLECTION_SAMPLE_PROVENANCE.use).toBe("diagnostic");
    expect(collectionSample).toHaveLength(24);
    expect(new Set(collectionSample.map(({ id }) => id)).size).toBe(24);
    expect(new Set(collectionSample.map(({ family }) => family)).size).toBe(24);
    for (const category of PILOT_CATEGORIES) {
      expect(collectionSample.filter((task) => task.category === category)).toHaveLength(4);
    }
    const earlierPrompts = new Set([...pilotTasks, ...panelTasks].map(({ prompt }) => prompt));
    for (const { id, prompt, split } of collectionSample) {
      expect(id).toMatch(/^collection-smoke\/v1\//);
      expect(split).toBe("development");
      expect(earlierPrompts.has(prompt)).toBe(false);
    }
  });

  it("accepts complete objective answers and rejects plain explanatory text", () => {
    for (const task of collectionSample) {
      const { scorer } = task;
      if (scorer.kind === "contains") throw new Error("The smoke sample requires fully objective scores");
      const answer = scorer.kind === "json" ? JSON.stringify(scorer.expected) : String(scorer.expected);
      expect(scorePilotAnswer(task, answer)).toBe(1);
      expect(scorePilotAnswer(task, `The answer is ${answer}`)).toBe(0);
    }
  });

  it("scores JSON by value and array order", () => {
    const ledger = collectionSample.find(({ id }) => id.endsWith("/ledger-variance"))!;
    const pairs = collectionSample.find(({ id }) => id.endsWith("/pair-names"))!;
    expect(scorePilotAnswer(ledger, '{ "short": true, "difference": -3 }')).toBe(1);
    expect(scorePilotAnswer(ledger, '{"short":"true","difference":-3}')).toBe(0);
    expect(scorePilotAnswer(pairs, '[["fern",0],["moss",2]]')).toBe(0);
  });
});
