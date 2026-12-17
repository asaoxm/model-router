import { describe, expect, it } from "vitest";
import { createLocalPanelPlanner, PANEL_TAGS } from "./panel-policies";
import { panelTasks } from "./panel-tasks";
import { pilotTasks, scorePilotAnswer } from "./pilot-tasks";

describe("local eight-model panel", () => {
  it("uses fresh prompts and keeps all members of each family in one split", () => {
    const previous = new Set(pilotTasks.map(({ prompt }) => prompt.trim().toLowerCase()));
    const prompts = new Set(panelTasks.map(({ prompt }) => prompt.trim().toLowerCase()));
    expect(prompts.size).toBe(60);
    expect([...prompts].some((prompt) => previous.has(prompt))).toBe(false);
    for (const split of ["train", "development", "test"] as const) {
      const members = panelTasks.filter((row) => row.split === split);
      expect(members).toHaveLength(split === "test" ? 12 : 24);
      for (const member of members) {
        expect(panelTasks.filter((task) => task.family === member.family).every((row) => row.split === split)).toBe(true);
      }
    }
    const escaped = panelTasks.find(({ id }) => id === "panel/formatting/string-escape/2")!;
    expect(scorePilotAnswer(escaped, JSON.stringify(["\\", "end"]))).toBe(1);
  });

  it("uses the existing static planners over only the measured roster", () => {
    const local = createLocalPanelPlanner(PANEL_TAGS.map((name) => ({
      name, details: { context_length: 16_384 }, capabilities: ["completion"],
    })), 29);
    expect(new Set(PANEL_TAGS).size).toBe(8);
    for (const variant of ["router/smart", "router/rules"] as const) {
      const prompt = "Write a SQL query to count rows.";
      const selected = local(prompt, 160, variant);
      expect(selected.length).toBeGreaterThan(0);
      expect(selected.every((tag) => PANEL_TAGS.includes(tag))).toBe(true);
      expect(local(prompt, 160, variant)).toEqual(selected);
    }
  });
});
