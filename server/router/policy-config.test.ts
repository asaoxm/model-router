import { describe, expect, it } from "vitest";
import { defaultPolicy, defaultPolicyYaml, loadPolicy } from "./policy";

describe("policy configuration", () => {
  it("defaults to static ordering", () => {
    expect(defaultPolicy().defaults.strategy).toBe("static");
    expect(loadPolicy(defaultPolicyYaml()).defaults.strategy).toBe("static");
  });

  it("merges a partial file over the defaults instead of replacing them", () => {
    const policy = loadPolicy("version: 1\ndefaults:\n  strategy: auto\n  maxAttempts: 2\n");
    expect(policy.defaults.strategy).toBe("auto");
    expect(policy.defaults.maxAttempts).toBe(2);
    expect(policy.virtual["router/rules"]).toBeDefined();
    expect(policy.tiers.tiny).toBeDefined();
  });

  it("rejects an unknown key instead of silently dropping it", () => {
    expect(() => loadPolicy("version: 1\ndefaults:\n  maxAttempt: 2\n")).toThrow(/unrecognized key/i);
    expect(() => loadPolicy("version: 1\nbogusKey: true\n")).toThrow(/unrecognized key/i);
  });

  it("rejects an invalid strategy value", () => {
    expect(() => loadPolicy("version: 1\ndefaults:\n  strategy: nope\n")).toThrow(/strategy/i);
  });
});
