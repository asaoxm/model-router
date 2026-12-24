import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadCatalogIndex, parseCatalogSnapshot } from "../../catalog/load";
import { withLocalOllama } from "../../catalog/ollama-local";
import { planRoute } from "../plan";
import { defaultPolicy } from "../policy";
import type { RouteContext } from "../stages";
import type { UtilityPreset } from "../utility";
import { abilityKey, abilityOf, familyKey, paramsFromNames } from "./ability";
import { chanceOf, readPrompt } from "./predict";
import { createValueRouter, estimateValue, isSpecialPurpose, parseValueArtifact } from "./rank";
import { promptTerms, TERM_BUCKETS } from "./terms";

const artifact = parseValueArtifact(readFileSync("catalog/research/router-value.v1.json", "utf8"));
const value = createValueRouter(artifact);
const tags = ["qwen3.5:4b-q4_K_M", "qwen3.5:0.8b", "mistral:7b-instruct-v0.3-q4_K_M"].map((name) => ({ name }));
const catalog = loadCatalogIndex(
  JSON.stringify(withLocalOllama(parseCatalogSnapshot(readFileSync("catalog/snapshot.json", "utf8")), tags, "2026-12-22T00:00:00Z")),
  readFileSync("catalog/research/routing-catalog.json", "utf8"),
);

function plan(prompt: string, providers: string[], utility: UtilityPreset = "balanced", extra: Partial<RouteContext> = {}) {
  const policy = defaultPolicy();
  return planRoute({ model: "router/smart", messages: [{ role: "user", content: prompt }] }, {
    catalog, value, policy: { ...policy, defaults: { ...policy.defaults, utility } },
    configuredProviders: new Set(providers), seed: 1, now: Date.parse("2026-12-22T00:00:00Z"), ...extra,
  });
}

describe("model ability", () => {
  it("gives one key to every spelling of a model", () => {
    for (const name of ["Qwen3-8B", "qwen/qwen3-8b", "qwen3:8b", "qwen3:8b-q4_K_M", "Qwen/Qwen3-8B-Instruct"]) expect(abilityKey(name)).toBe("qwen38b");
    expect(familyKey("qwen3.5:4b-q4_K_M")).toBe("qwen3.5");
    expect(familyKey("openai/gpt-5")).toBeNull();
    expect(paramsFromNames(["granite4:350m"])).toBeCloseTo(0.35);
    expect(paramsFromNames(["qwen3-235b-a22b"])).toBe(235);
    expect(paramsFromNames(["gpt-5"])).toBeUndefined();
  });

  it("uses the published index first and marks estimates down", () => {
    expect(abilityOf({ names: ["gemma2:9b"], reasoning: false }, artifact.ability)).toMatchObject({ source: "published", index: 112.06 });
    const estimated = abilityOf({ names: ["somebody/new-model"], reasoning: true, released: "2026-12", outputPerMTok: 500 }, artifact.ability)!;
    expect(estimated.source).toBe("estimated");
    expect(estimated.index).toBe(artifact.ability.estimatedCap);
    expect(estimated.sd).toBeGreaterThan(artifact.ability.publishedSd);
  });

  it("orders unlisted local models by family age and size", () => {
    const of = (name: string) => abilityOf({ names: [name], reasoning: false }, artifact.ability)!.index;
    expect(of("qwen3.5:4b-q4_K_M")).toBeGreaterThan(of("qwen3.5:2b"));
    expect(of("qwen3.5:2b")).toBeGreaterThan(of("mistral:7b-instruct-v0.3-q4_K_M"));
  });

  it("does not guess without a price or a size", () => {
    expect(abilityOf({ names: ["mystery"], reasoning: false, released: "2026-01" }, artifact.ability)).toBeNull();
  });
});

describe("prompt prediction", () => {
  it("reads any text into bounded, repeatable features", () => {
    const terms = promptTerms("Solve $x^2 = 4$ for x.");
    expect(promptTerms("Solve $x^2 = 4$ for x.")).toEqual(terms);
    expect([...terms.keys()].every((bucket) => bucket >= 0 && bucket < TERM_BUCKETS + 4)).toBe(true);
    expect(promptTerms("").size).toBe(0);
    expect(Number.isFinite(readPrompt("", artifact).direct.ease)).toBe(true);
  });

  it("expects a short answer when only a label or a word is asked for", () => {
    const label = readPrompt("Classify the message as SPAM or HAM. Reply with only the label.\n\nMessage: You won a prize, click here.", artifact);
    const proof = readPrompt("Prove that for every prime $p > 3$, $p^2 - 1$ is divisible by 24. Show every step.", artifact);
    for (const kind of ["direct", "reasoning"] as const) expect(label[kind].tokens).toBeLessThan(proof[kind].tokens / 3);
    expect(label.direct.tokens).toBeLessThan(100);
  });

  it("gives an abler model a better chance and an uncertain one a chance nearer to even", () => {
    const outlook = readPrompt("What is the capital of France?", artifact);
    const chance = (index: number, sd: number) => chanceOf(outlook, { index, sd, source: "published" }, false, artifact);
    expect(chance(150, 5)).toBeGreaterThan(chance(120, 5));
    expect(chance(150, 5)).toBeGreaterThan(chance(150, 20));
  });
});

describe("Smart routing by value", () => {
  it("picks the ablest local model when only Ollama is connected", () => {
    const { attempts, trace } = plan("Write a Python function that merges overlapping intervals.", ["ollama"]);
    expect(attempts[0]!.modelId).toBe("ollama/qwen3.5-4b-q4_k_m");
    expect(trace.recommendations![0]).toMatchObject({ estimatedCostUsd: 0, evidence: "catalog" });
    expect(trace.recommendations![0]!.reasoning[0]).toMatch(/^Predicted \d+% chance of a right answer, at no token cost\.$/);
  });

  it("places a private local model by the size its runtime reports", () => {
    const own = loadCatalogIndex(JSON.stringify(withLocalOllama(parseCatalogSnapshot(readFileSync("catalog/snapshot.json", "utf8")),
      [{ name: "my-tune:latest", details: { parameter_size: "873.44M" } }, { name: "my-other-tune:latest" }], "2026-12-22T00:00:00Z")));
    expect(own.getModel("ollama/my-tune-latest")?.paramsB).toBeCloseTo(0.873);
    expect(value.profile(own, "ollama/my-tune-latest")?.ability.source).toBe("estimated");
    expect(value.profile(own, "ollama/my-other-tune-latest")).toBeNull();
  });

  it("ranks speech, image and other special models after general ones", () => {
    for (const id of ["google/gemini-3.5-live-translate-preview", "google/gemini-3.1-flash-lite-image", "openai/whisper-large-v3", "qwen/qwen3-embedding-4b", "meta/llama-guard-4-12b", "openai/gpt-oss-safeguard-20b"]) {
      expect(isSpecialPurpose(id), id).toBe(true);
      expect(value.profile(catalog, id), id).toBeNull();
    }
    for (const id of ["openai/gpt-5.5", "anthropic/claude-haiku-5-5", "alibaba/qwen3.8-27b", "google/gemini-3.6-flash", "ollama/qwen3.5-4b-q4_k_m", "deepseek/deepseek-chat"]) expect(isSpecialPurpose(id), id).toBe(false);
    for (const prompt of ["Classify as SPAM or HAM. Reply with only the label. You won!", "Prove that there are infinitely many primes."]) {
      for (const utility of ["cheapest", "balanced", "quality"] as const) {
        for (const option of plan(prompt, ["google", "openai", "groq"], utility).trace.recommendations!) expect(isSpecialPurpose(option.modelId), option.modelId).toBe(false);
      }
    }
  });

  it("sends a greeting to a free local model and harder work to a cloud model", () => {
    const providers = ["ollama", "openai", "anthropic"];
    expect(plan("hi", providers).attempts[0]!.providerId).toBe("ollama");
    expect(plan("Write a Python function that merges overlapping intervals.", providers).attempts[0]!.providerId).not.toBe("ollama");
  });

  it("pays more only when the policy says an answer is worth more", () => {
    const cost = (utility: UtilityPreset) => plan("Prove that there are infinitely many primes.", ["openai", "anthropic", "google"], utility).trace.recommendations![0]!.estimatedCostUsd!;
    expect(cost("cheapest")).toBeLessThanOrEqual(cost("balanced"));
    expect(cost("balanced")).toBeLessThan(cost("quality"));
  });

  it("does not believe a $0 price for a paid model from a provider nobody connected", () => {
    const { trace } = plan("Prove that there are infinitely many primes.", ["openai"], "balanced", { assumeAvailable: true });
    for (const option of trace.recommendations!) {
      const paid = catalog.getEndpoints(option.modelId).some((endpoint) => endpoint.pricing.completionPico > 0);
      const local = catalog.getProvider(option.providerId)?.kind === "local";
      if (paid && !local) expect(option.estimatedCostUsd).toBeGreaterThan(0);
    }
  });

  it("caps the expected answer at max_tokens and leaves unknown models unscored", () => {
    const options = ["openai/gpt-5", "no/such-model"].map((modelId) => ({ modelId, cost: (tokens: number) => tokens / 1e6 }));
    const [known, unknown] = estimateValue(options, { text: "Explain gravity.", easy: false, maxTokens: 20, preset: "balanced" }, value, catalog);
    expect(known!.outputTokens).toBe(20);
    expect(known!.costUsd).toBeCloseTo(20 / 1e6);
    expect(unknown).toBeNull();
  });

  it("keeps the catalog rules when no artifact is loaded", () => {
    const policy = defaultPolicy();
    const { trace } = planRoute({ model: "router/smart", messages: [{ role: "user", content: "Explain gravity." }] }, {
      catalog, policy, configuredProviders: new Set(["openai"]), seed: 1, now: Date.parse("2026-12-22T00:00:00Z"),
    });
    expect(trace.recommendations![0]!.reasoning.join(" ")).not.toContain("Predicted");
  });
});
