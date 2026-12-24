import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AGENT_RUNS, modelOf, projectOf, runSplitOf, type RunData } from "./agent-runs-data";
import { HARD_CODING, type HardData } from "./hard-coding-data";

describe("agent runs", () => {
  it("reads one model name from every publisher's spelling", () => {
    const names: Record<string, string> = {
      "20260217_mini-v2.0.0_claude-4-5-opus-high": "claude-opus-4.5", "20251124_mini-v1.16.0_claude-opus-4-5-20251101": "claude-opus-4.5",
      "20250929_mini-v1.13.3_sonnet-4-5-20250929": "claude-sonnet-4.5", "20250726_mini-v1.0.0_claude-sonnet-4-20250514": "claude-sonnet-4",
      "20260217_mini-v2.0.0_gpt-5-2-high": "gpt-5.2", "20251211_mini-v1.17.2_gpt-5.2-2025-12-11": "gpt-5.2", "20260217_mini-v2.0.0_deepseek-3-2-high": "deepseek-v3.2",
      "20260213_mini-v2.0.0a0_minimax-2-5": "minimax-m2.5", "v3-2k-traj-claude-opus-4.7": "claude-opus-4.7", luna: "gpt-5.6-luna",
    };
    for (const [config, model] of Object.entries(names)) expect(modelOf(config), config).toBe(model);
  });

  it("treats mirrors and forks as one project and always splits it the same way", () => {
    expect(projectOf("swesmith/Cog-Creators__Red-DiscordBot.33e0eac7")).toBe("red-discordbot");
    expect(projectOf("Cog-Creators/Red-DiscordBot")).toBe("red-discordbot");
    expect(runSplitOf("django")).toBe(runSplitOf("django"));
  });

  // The data is built locally and not in the repository.
  it.skipIf(!existsSync(join(AGENT_RUNS, "dataset.json")) || !existsSync(join(HARD_CODING, "dataset.json")))("keeps test projects out, and holdout apart from train", () => {
    const data = JSON.parse(readFileSync(join(AGENT_RUNS, "dataset.json"), "utf8")) as RunData;
    const hard = JSON.parse(readFileSync(join(HARD_CODING, "dataset.json"), "utf8")) as HardData;
    const test = new Set(hard.tasks.filter((task) => task.split === "test").map((task) => projectOf(task.repo)));
    expect(data.tasks.filter((task) => test.has(task.repo))).toEqual([]);
    const train = new Set(data.tasks.filter((task) => task.split === "train").map((task) => task.repo));
    expect(data.tasks.filter((task) => task.split === "holdout" && train.has(task.repo))).toEqual([]);
    const testIds = new Set(hard.tasks.filter((task) => task.split === "test").map((task) => task.id));
    expect(data.tasks.filter((task) => testIds.has(task.id))).toEqual([]);
    expect(new Set(data.tasks.map((task) => `${task.source}\n${task.id}`)).size).toBe(data.tasks.length);
  });
});
