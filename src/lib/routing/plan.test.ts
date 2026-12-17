import { describe, expect, it } from "vitest";
import { detectConditions, defaultPolicy, planRouting, PRESET_TIERS } from "./plan";

describe("detectConditions", () => {
  it("detects images and tool use from the request", () => {
    expect(detectConditions({ prompt: "describe this", hasImage: true, usesTools: true })).toEqual(
      expect.arrayContaining(["image", "tools"]),
    );
  });

  it("detects code and math", () => {
    expect(detectConditions({ prompt: "const x = await fetch(url);" })).toContain("code");
    expect(detectConditions({ prompt: "Prove that this equation holds step by step" })).toContain("math");
  });

  it("marks short and long prompts", () => {
    expect(detectConditions({ prompt: "hi there" })).toContain("short");
    expect(detectConditions({ prompt: Array.from({ length: 150 }, () => "word").join(" ") })).toContain("long");
  });
});

describe("planRouting", () => {
  it("uses the preset order when no rule matches", () => {
    const policy = { ...defaultPolicy(), rules: [] };
    const plan = planRouting(policy, { prompt: "hello" });
    expect(plan.targets.map((target) => (target.kind === "tier" ? target.tier : target.kind))).toEqual(
      PRESET_TIERS.balanced,
    );
    expect(plan.rulesApplied).toHaveLength(0);
  });

  it("puts matching rules before the default order", () => {
    const plan = planRouting(defaultPolicy(), { prompt: "explain this", hasImage: true });
    expect(plan.targets[0]).toEqual({ kind: "tier", tier: "large" });
    expect(plan.rulesApplied[0]).toContain("image");
  });

  it("follows a custom fallback chain", () => {
    const policy = {
      ...defaultPolicy(),
      preset: "custom" as const,
      fallbacks: [
        { id: "one", label: "Small models", target: { kind: "tier" as const, tier: "small" as const } },
        { id: "two", label: "Large models", target: { kind: "tier" as const, tier: "large" as const } },
      ],
      rules: [],
    };
    const plan = planRouting(policy, { prompt: "hello" });
    expect(plan.targets).toEqual([
      { kind: "tier", tier: "small" },
      { kind: "tier", tier: "large" },
    ]);
  });

  it("collapses duplicate neighbours", () => {
    const policy = {
      ...defaultPolicy(),
      rules: [{ id: "r", when: "image" as const, target: { kind: "tier" as const, tier: "medium" as const } }],
    };
    const plan = planRouting(policy, { prompt: "hello", hasImage: true });
    expect(plan.targets).toEqual([
      { kind: "tier", tier: "medium" },
      { kind: "tier", tier: "large" },
      { kind: "tier", tier: "small" },
    ]);
  });
});
