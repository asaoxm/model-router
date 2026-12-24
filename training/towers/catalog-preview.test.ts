import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { indexSnapshot, loadCatalogIndex, mergedSnapshot } from "../../server/catalog/load";
import { defaultPolicy } from "../../server/router/policy";
import type { RouteContext, RouteRequest } from "../../server/router/stages";
import { previewCatalog } from "./catalog-preview";
import { LOCAL_PREVIEW_MODEL, type LocalPlannerInput, type LocalPlannerResult } from "./preview-planner";

const ASTRA = "openai/gpt-6.2-astra";
const catalogText = [readFileSync("catalog/snapshot.json", "utf8"), readFileSync("catalog/research/routing-catalog.json", "utf8")] as const;
const catalog = loadCatalogIndex(...catalogText);
const complex = "Plan a very complex production migration. Research the latest primary docs, compare API compatibility, design a TypeScript rollout, and validate the test and rollback stages.";
const context = (providers: string[] = []): RouteContext => ({
  catalog, configuredProviders: new Set(providers), policy: defaultPolicy(), now: Date.UTC(2026, 10, 30), seed: 3,
});
const request = (content: string, options: Partial<RouteRequest> = {}): RouteRequest => ({
  model: "router/smart", messages: [{ role: "user", content }], ...options,
});
function proposal(input: LocalPlannerInput, ids: readonly string[]): LocalPlannerResult {
  const { task, complexity, research, planning, decomposition } = input.assessment;
  return { source: "ollama", model: LOCAL_PREVIEW_MODEL,
    assessment: { task, complexity, research, planning, decomposition: { ...decomposition, steps: [...decomposition.steps] } },
    ranking: ids.slice(0, 3).map((id) => ({ id, reason: "Fits the requested workload." })) };
}

describe("offline catalog preview", () => {
  it("admits hosted Astra for very complex work and distinguishes configured scope", async () => {
    const planner = vi.fn(async (input: LocalPlannerInput) => {
      expect(input.candidates.length).toBeLessThanOrEqual(10);
      expect(input.candidates.map(({ id }) => id)).toContain(ASTRA);
      return proposal(input, [ASTRA, ...input.candidates.filter(({ id }) => id !== ASTRA).map(({ id }) => id)]);
    });
    const zeroKeys = await previewCatalog(request(complex), context(), planner);
    expect(zeroKeys.assessment).toMatchObject({ complexity: "very-complex", research: { recommended: true },
      planning: { recommended: true }, decomposition: { recommended: true } });
    expect(zeroKeys.coverage.catalogModels).toBe(catalog.counts.models);
    expect(zeroKeys.coverage.eligibleModels).toBeGreaterThan(100);
    expect(zeroKeys.overall[0]).toMatchObject({ modelId: ASTRA, setup: "needs-provider-credential", credentialName: expect.stringMatching(/_API_KEY$/) });
    expect(zeroKeys.frontierReference?.source).toContain("gpt-6.2-astra");
    expect(zeroKeys.available).toEqual([]);

    const withKey = await previewCatalog(request(complex), context(["openai"]), planner);
    expect(withKey.available[0]).toMatchObject({ modelId: ASTRA, setup: "configured" });
    expect(withKey.available.every((option) => option.providerId === "openai")).toBe(true);
  });

  it("uses a lightweight greeting shortlist without research or local inference", async () => {
    const planner = vi.fn();
    const result = await previewCatalog(request("How are you?"), context(), planner);
    expect(planner).not.toHaveBeenCalled();
    expect(result.assessment).toMatchObject({ complexity: "simple", research: { recommended: false },
      planning: { recommended: false }, decomposition: { recommended: false, steps: [] } });
    expect(result.overall).toHaveLength(3);
    expect(result.frontierReference).toBeNull();
  });

  it("keeps unattested model IDs out and respects video, tools, and price constraints", async () => {
    const canSuggest = async (input: LocalPlannerInput) => {
      expect(input.candidates.map(({ id }) => id)).not.toContain(ASTRA);
      return proposal(input, ["openai/imaginary-model", ASTRA]);
    };
    const media = await previewCatalog(request(complex, { inputModalities: ["image", "video"], hasJsonSchema: true }), context(), canSuggest);
    expect(media.assessment.modalities).toEqual(["text", "image", "video"]);
    expect(media.overall.length).toBeGreaterThan(0);
    expect(media.overall.every(({ surface }) => surface === "native")).toBe(true);
    const capped = await previewCatalog(request(complex, { provider: { only: ["openai"], max_price: { prompt: 1 } } }), context(), canSuggest);
    expect(capped.frontierReference).toBeNull();
    expect(capped.overall.every(({ modelId }) => modelId !== ASTRA && modelId !== "openai/imaginary-model")).toBe(true);
    const tools = await previewCatalog(request(complex, { hasTools: true }), context(),
      async (input) => proposal(input, ["openai/imaginary-model", ...input.candidates.map(({ id }) => id)]));
    expect(tools.overall.length).toBeGreaterThan(0);
    expect(tools.overall.every(({ modelId, providerId }) => modelId !== "openai/imaginary-model"
      && catalog.getEndpoints(modelId).some((offer) => offer.providerId === providerId && offer.supportedParameters.includes("tools")))).toBe(true);
  });

  it("preserves a supplied-material restriction and returns catalog advice when Ollama is unavailable", async () => {
    const text = "Compare the current migration options using only the supplied information. Do not browse or research outside sources.";
    const hallucinatedResearch = async (input: LocalPlannerInput) => {
      const value = proposal(input, input.candidates.map(({ id }) => id));
      if (value.source === "ollama") value.assessment.research = { recommended: true, reason: "Search the web." };
      return value;
    };
    const restricted = await previewCatalog(request(text), context(), hallucinatedResearch);
    expect(restricted.assessment.research).toMatchObject({ recommended: false, reason: expect.stringMatching(/supplied/) });
    const fallback = await previewCatalog(request(complex), context(), async () => ({
      source: "unavailable", model: LOCAL_PREVIEW_MODEL, reason: "The loopback planner timed out.",
    }));
    expect(fallback.planner).toMatchObject({ source: "catalog", reason: expect.stringMatching(/timed out/) });
    expect(fallback.frontierReference?.modelId).toBe(ASTRA);
  });

  it("treats a conflicting zero-priced offer as unknown and excludes it from price-capped recommendations", async () => {
    const snapshot = mergedSnapshot(...catalogText);
    for (const offer of snapshot.endpoints) if (offer.providerId === "kenari") offer.pricing = { ...offer.pricing, promptPico: 0, completionPico: 0 };
    const zeroPriced = { ...context(), catalog: indexSnapshot(snapshot) };
    const options = await previewCatalog(request(complex, { provider: { only: ["kenari"], order: ["kenari"] } }), zeroPriced, null);
    const paid = options.overall.find(({ modelId }) => (catalog.getModel(modelId)?.research?.facts.input_price as number) > 0);
    expect(paid).toBeDefined();
    expect(paid?.estimatedCostUsd).toBeNull();
    const capped = await previewCatalog(request(complex, {
      provider: { only: ["kenari"], max_price: { prompt: 0, completion: 0 } },
    }), zeroPriced, null);
    expect(capped.overall.some(({ modelId }) => modelId === paid?.modelId)).toBe(false);
  });
});
