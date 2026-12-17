import { describe, expect, it } from "vitest";
import { measuredAffinity, normalise, tierFor, TIER_PRIOR } from "./affinity";
import { buildResearch, type BuildInput } from "./build";
import { ProfileIndex } from "./index";
import { signature, SignatureIndex } from "./signature";

const retrievedAt = "2026-10-31T00:00:00.000Z";

const input: BuildInput = {
  retrievedAt,
  modelsDev: {
    acme: {
      id: "acme",
      models: {
        "big-2": {
          id: "big-2",
          name: "Acme: Big 2",
          family: "acme-big",
          canonical_model_id: "acme/big-2",
          tool_call: true,
          reasoning: true,
          attachment: true,
          temperature: false,
          open_weights: true,
          release_date: "2026-01-02",
          knowledge: "2026-01",
          modalities: { input: ["text", "image"], output: ["text"] },
          limit: { context: 200_000, output: 64_000 },
          cost: { input: 10, output: 20, cache_read: 2 },
        },
        "small-1": {
          id: "small-1",
          name: "Acme Small 1",
          family: "acme-small",
          canonical_model_id: "acme/small-1",
          tool_call: false,
          temperature: true,
          modalities: { input: ["text"], output: ["text"] },
          limit: { context: 32_000, output: 8_000 },
          cost: { input: 1, output: 2 },
        },
      },
    },
  },
  openrouter: {
    data: [
      {
        id: "acme/big-2",
        name: "Acme Big 2",
        context_length: 250_000,
        pricing: { prompt: "0.00002", completion: "0.00004" },
        supported_parameters: ["tools", "response_format", "reasoning"],
        knowledge_cutoff: "2026-02",
        architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
      },
    ],
  },
  aiderYaml: "- model: Acme Big 2\n  pass_rate_2: 68\n  date: 2026-10-01\n",
  swebench: [
    {
      name: "Verified",
      results: [{ model_display: "Acme Small 1", resolved: 40, agent: "mini-agent" }],
    },
  ],
};

describe("name signatures", () => {
  it("matches leaderboard names to canonical ids", () => {
    expect(signature("Claude 4.5 Opus")).toBe(signature("claude-opus-4-5"));
    expect(signature("GPT-4o mini")).toBe(signature("gpt-4o-mini"));
    expect(signature("Acme Big 2")).toBe(signature("acme/big-2"));
  });

  it("does not match different model generations", () => {
    expect(signature("Claude Opus 4.5")).not.toBe(signature("Claude Opus 4.6"));
  });

  it("prefers the vendor hint and reports ambiguity", () => {
    const index = new SignatureIndex([
      { id: "acme/thing-1", vendor: "acme" },
      { id: "other/thing-1", vendor: "other" },
    ]);
    expect(index.lookup("Thing 1", "Acme")).toEqual({ id: "acme/thing-1", ambiguous: false });
    expect(index.lookup("Thing 1")).toEqual({ id: "acme/thing-1", ambiguous: true });
    expect(index.lookup("Nothing 9")).toBeNull();
  });
});

describe("affinity", () => {
  it("uses fixed anchors, not per-run min/max", () => {
    expect(normalise(0, 0, 85)).toBe(0);
    expect(normalise(42.5, 0, 85)).toBe(0.5);
    expect(normalise(85, 0, 85)).toBe(1);
    expect(normalise(200, 0, 85)).toBe(1);
  });

  it("renormalises over the benchmarks a model actually has", () => {
    const code = measuredAffinity("code", { aider_polyglot: { value: 68 } });
    expect(code?.evidence).toBe("B");
    expect(code?.affinity).toBeCloseTo(0.8, 2);
    expect(measuredAffinity("math", { aider_polyglot: { value: 68 } })).toBeNull();
  });

  it("derives tiers from parameters first, then output price", () => {
    expect(tierFor({ parameters: 400_000_000_000, outputPricePerMTok: 0.1 })).toBe("frontier");
    expect(tierFor({ parameters: 12_000_000_000, outputPricePerMTok: 0.1 })).toBe("medium");
    expect(tierFor({ parameters: null, outputPricePerMTok: 20 })).toBe("large");
    expect(tierFor({ parameters: null, outputPricePerMTok: 0.01 })).toBe("tiny");
  });
});

describe("research build", () => {
  const result = buildResearch(input);
  const big = result.records.find((record) => record.id === "acme/big-2")!;
  const small = result.records.find((record) => record.id === "acme/small-1")!;

  it("produces canonical records, not per-provider duplicates", () => {
    expect(result.records).toHaveLength(2);
    expect(big.providerIds).toEqual({ acme: "big-2" });
  });

  it("merges identity, limits, features and the cheapest price", () => {
    expect(big.limits.contextWindow?.value).toBe(250_000);
    expect(big.limits.knowledgeCutoff?.value).toBe("2026-02");
    expect(big.features.tools?.value).toBe(true);
    expect(big.features.vision?.value).toBe(true);
    expect(big.pricing.inputPerMTok?.value).toBe("10");
    expect(big.quirks.unsupportedParams).toContain("temperature unsupported");
    expect(big.architecture.openWeights?.value).toBe(true);
  });

  it("records measured evidence only where a benchmark applies", () => {
    expect(big.profile.categories.code.evidence).toBe("B");
    expect(big.profile.categories.code.basis).toContain("measured");
    expect(big.profile.categories.code.metrics[0]?.value).toBe(68);
    expect(big.profile.categories.code.metrics[0]?.benchmark).toBe("Aider polyglot");
    expect(small.profile.categories.code.metrics[0]?.benchmark).toBe("SWE-bench Verified");
    expect(small.profile.categories.code.evidence).toBe("B");
    expect(small.profile.categories.math.evidence).toBe("C");
    expect(small.profile.categories.math.affinity).toBe(TIER_PRIOR.medium);
  });

  it("emits a compact runtime index that agrees with the records", () => {
    expect(result.index.counts.models).toBe(2);
    expect(result.index.counts.measured).toBe(2);
    const index = ProfileIndex.fromData(result.index);
    expect(index.get("acme/big-2")?.categories.code).toEqual([0.8, 2]);
    expect(index.affinity("acme/missing", "code")).toBeNull();
  });

  it("round-trips through the runtime index parser", () => {
    const parsed = ProfileIndex.parse(JSON.stringify(result.index));
    expect(parsed.size()).toBe(2);
    expect(parsed.evidence("acme/big-2", "code")).toBe(2);
  });
});
