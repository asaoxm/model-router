import { describe, expect, it } from "vitest";
import { assemble, splitOf } from "./hard-coding-data";
import { cellCost, fitLogistic, repoInterval } from "./hard-coding-eval";

const models = ["claude-opus-5.5-high", "gpt-6.1-sol-high", "gpt-5.6-sol-high", "gpt-5.6-luna-xhigh", "kimi-k3.1-pro-max", "kimi-k3-max",
  "deepseek-v4.1-flash-max", "deepseek-v4-flash-max", "glm-5.3-flash-max", "qwen3.8-27b-xhigh", "qwen3.6-27b-thinking"].map((name) => `swelike__${name}`);
const run = (config: string, taskId: string, index: number, pass: 0 | 1) => ({ config, taskId, run: index, pass, input: 100, cached: 80, output: 10 });

describe("hard-coding test set", () => {
  it("keeps every task of a repository on one side and uses both sides", () => {
    expect(splitOf("Flutter/packages")).toBe(splitOf("flutter/packages"));
    expect(new Set(Array.from({ length: 40 }, (_, at) => splitOf(`owner/repo-${at}`)))).toEqual(new Set(["dev", "test"]));
  });

  it("adds up runs in order and drops tasks that some model never attempted", () => {
    const task = (id: string) => ({ id, repo: "a/b", language: "swift", month: "2026-06", text: "Fix it" });
    const part = assemble("longtail", [
      { tasks: [], runs: models.flatMap((config) => [run(config, "whole", 1, 0), run(config, "whole", 0, 1)]) },
      { tasks: [], runs: models.slice(1).map((config) => run(config, "partial", 0, 1)) },
    ], [task("whole"), task("partial")]);
    expect(part.tasks.map(({ id }) => id)).toEqual(["whole"]);
    expect(part.cells).toHaveLength(models.length);
    expect(part.cells[0]).toMatchObject({ passes: [1, 0], input: 200, cached: 160, output: 20 });
  });
});

describe("hard-coding measurements", () => {
  const price = { inputUsd: 1, cachedUsd: 0.1, outputUsd: 5 };
  const cell = { config: "x", set: "python" as const, taskId: "t", passes: [1, 0] as (0 | 1)[], input: 200, cached: 160, output: 20 };

  it("charges cached input at its own rate, per attempt", () => {
    expect(cellCost(cell, price, 0.5)).toBeCloseTo((40 + 16 + 100) / 2);
  });

  it("uses the usual cached share when an attempt recorded none", () => {
    expect(cellCost({ ...cell, cached: 0 }, price, 0.5)).toBeCloseTo((100 + 10 + 100) / 2);
  });

  it("fits a clear signal and ignores a constant one", () => {
    const rows = Array.from({ length: 200 }, (_, at) => ({ x: [at % 2, 7], y: at % 2 ? 0.9 : 0.1 }));
    const model = fitLogistic(rows);
    expect(model([1, 7])).toBeGreaterThan(0.8);
    expect(model([0, 7])).toBeLessThan(0.2);
  });

  it("widens the interval when tasks come from few repositories", () => {
    const values = Array.from({ length: 60 }, (_, at) => at < 30 ? 1 : 0);
    const width = (repos: string[]) => { const { low, high } = repoInterval(values, repos); return high - low; };
    expect(width(values.map((_, at) => at < 30 ? `a${Math.floor(at / 15)}` : `b${Math.floor(at / 15)}`))).toBeGreaterThan(width(values.map((_, at) => String(at))));
  });
});
