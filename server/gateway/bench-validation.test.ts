import { describe, expect, it } from "vitest";
import type { CatalogIndex } from "../catalog/index";
import { validateCandidates } from "./bench-api";

function catalog(overrides: {
  models?: string[];
  providers?: string[];
  endpoints?: { modelId: string; providerId: string }[];
} = {}): CatalogIndex {
  const models = new Set(overrides.models ?? ["a/b", "judge/model"]);
  const providers = new Set(overrides.providers ?? ["p1"]);
  const endpoints = overrides.endpoints ?? [{ modelId: "a/b", providerId: "p1" }];
  return {
    getModel: (id: string) => (models.has(id) ? { id } : null),
    getProvider: (id: string) => (providers.has(id) ? { id } : null),
    getEndpoints: (id: string) => endpoints.filter((endpoint) => endpoint.modelId === id),
  } as unknown as CatalogIndex;
}

function config(overrides: Record<string, unknown> = {}) {
  return {
    suiteId: "s",
    sampleSeed: 0,
    candidates: [{ kind: "model" as const, modelId: "a/b", providerId: "p1" }],
    pinProvider: true,
    temperature: 0,
    maxTokens: 100,
    localThinking: "on" as const,
    repeats: 1,
    concurrency: 1,
    perProviderConcurrency: 1,
    budgetUsd: 1,
    mode: "score" as const,
    dryRun: false,
    ...overrides,
  };
}

describe("benchmark candidate validation", () => {
  it("accepts a model served by a configured provider", () => {
    expect(
      validateCandidates(config(), [], {
        catalog: catalog(),
        configuredProviders: new Set(["p1"]),
      }),
    ).toBeNull();
  });

  it("refuses an unknown model", () => {
    const problem = validateCandidates(config({ candidates: [{ kind: "model", modelId: "x/y", providerId: "p1" }] }), [], {
      catalog: catalog(),
      configuredProviders: new Set(["p1"]),
    });
    expect(problem?.message).toContain("Unknown model");
  });

  it("refuses an unknown provider and one that does not serve the model", () => {
    expect(
      validateCandidates(config({ candidates: [{ kind: "model", modelId: "a/b", providerId: "nope" }] }), [], {
        catalog: catalog(),
      })?.message,
    ).toContain("Unknown provider");
    expect(
      validateCandidates(config({ candidates: [{ kind: "model", modelId: "a/b", providerId: "p2" }] }), [], {
        catalog: catalog({ providers: ["p1", "p2"] }),
      })?.message,
    ).toContain("does not serve");
  });

  it("refuses a pinned provider without a key", () => {
    const problem = validateCandidates(config(), [], { catalog: catalog(), configuredProviders: new Set() });
    expect(problem?.message).toContain("no key configured");
  });

  it("refuses a judge model outside the catalog and an unknown rubric", () => {
    expect(
      validateCandidates(config({ judge: { model: "nope/judge", rubricId: "correctness" } }), [], {
        catalog: catalog(),
        configuredProviders: new Set(["p1"]),
      })?.field,
    ).toBe("judge.model");
    expect(
      validateCandidates(config({ judge: { model: "judge/model", rubricId: "vibes" } }), [], {
        catalog: catalog(),
        configuredProviders: new Set(["p1"]),
      })?.field,
    ).toBe("judge.rubricId");
  });

  it("refuses a judge-scored task with an unknown rubric", () => {
    const problem = validateCandidates(config(), [{ scorer: { kind: "judge", rubricId: "vibes" } }], {
      catalog: catalog(),
      configuredProviders: new Set(["p1"]),
    });
    expect(problem?.field).toBe("suiteId");
  });

  it("needs a grader for a task set graded by an AI grader, in any mode", () => {
    const graded = [{ scorer: { kind: "judge", rubricId: "correctness" } }];
    const deps = { catalog: catalog(), configuredProviders: new Set(["p1"]) };
    expect(validateCandidates(config(), graded, deps)).toEqual({
      message: "This task set is graded by an AI grader. Choose a grader model.", field: "judge.model",
    });
    expect(validateCandidates(config({ judge: { model: "judge/model", rubricId: "correctness", allowCandidateJudge: false } }), graded, deps))
      .toBeNull();
  });
});
