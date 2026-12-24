import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadCatalogIndex } from "../../catalog/load";
import { planRoute } from "../plan";
import { defaultPolicy } from "../policy";
import type { RouteRequest } from "../stages";
import type { UtilityPreset } from "../utility";
import { AGENT_TASK, agentChance, agentTaskCostUsd } from "./agent";
import { createValueRouter, parseValueArtifact } from "./rank";

const value = createValueRouter(parseValueArtifact(readFileSync("catalog/research/router-value.v1.json", "utf8")));
const catalog = loadCatalogIndex(readFileSync("catalog/snapshot.json", "utf8"), readFileSync("catalog/research/routing-catalog.json", "utf8"));
const ISSUE = "Fix the deadlock in the lock manager of this repository and add unit tests.";

function top(request: Partial<RouteRequest>, utility: UtilityPreset = "quality") {
  const policy = defaultPolicy();
  return planRoute({ model: "router/smart", messages: [{ role: "user", content: ISSUE }], ...request }, {
    catalog, value, policy: { ...policy, defaults: { ...policy.defaults, utility } },
    configuredProviders: new Set(["anthropic"]), seed: 1, now: Date.parse("2026-12-24T00:00:00Z"),
  }).trace.recommendations![0]!;
}

describe("agent task estimate", () => {
  it("charges cached input at the cache price, or in full when none is listed", () => {
    const price = { promptPico: 5_000_000, completionPico: 25_000_000 };
    const output = AGENT_TASK.output * 25e-6;
    expect(agentTaskCostUsd({ ...price, cacheReadPico: 500_000 })).toBeCloseTo(AGENT_TASK.freshInput * 5e-6 + AGENT_TASK.cachedInput * 0.5e-6 + output, 9);
    const full = (AGENT_TASK.freshInput + AGENT_TASK.cachedInput) * 5e-6 + output;
    expect(agentTaskCostUsd(price)).toBeCloseTo(full, 9);
    expect(agentTaskCostUsd({ ...price, cacheReadPico: 0 })).toBeCloseTo(full, 9);
    expect(agentTaskCostUsd({ promptPico: 0, completionPico: 0 })).toBe(0);
  });

  it("gives a more able model a better chance", () => {
    const chance = (index: number) => agentChance({ index, sd: 3, source: "published" });
    expect(chance(170)).toBeGreaterThan(chance(150));
    expect(chance(150)).toBeLessThan(0.5);
  });
});

describe("Smart with a coding agent", () => {
  it("prices the whole task, and says so", () => {
    const reply = top({});
    const agent = top({ hasTools: true, agentWork: true });
    expect(agent.estimatedCostUsd!).toBeGreaterThan(20 * reply.estimatedCostUsd!);
    expect(agent.reasoning.join(" ")).toContain("for the whole task");
  });

  it("prefers an abler model as a finished task becomes worth more", () => {
    const cost = (utility: UtilityPreset) => top({ hasTools: true, agentWork: true }, utility).estimatedCostUsd!;
    expect(cost("quality")).toBeGreaterThan(cost("cheapest"));
  });

  it("keeps its choice while the conversation grows", () => {
    const first = { role: "user", content: ISSUE };
    const later = [first, ...Array.from({ length: 40 }, () => ({ role: "tool", content: "const x = 1;\n".repeat(200) }))];
    const agent = { hasTools: true, agentWork: true };
    expect(top({ ...agent, messages: later })).toEqual(top({ ...agent, messages: [first] }));
  });

  it("counts a coding task with unnamed tools as agent work, but not one whose tools say otherwise", () => {
    expect(top({ hasTools: true }).reasoning.join(" ")).toContain("coding-agent task");
    expect(top({ hasTools: true, agentWork: false }).reasoning.join(" ")).not.toContain("coding-agent task");
    expect(top({ hasTools: true, messages: [{ role: "user", content: "What is the capital of France?" }] }).reasoning.join(" ")).not.toContain("coding-agent task");
  });
});
