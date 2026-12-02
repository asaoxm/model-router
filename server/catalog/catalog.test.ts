import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CatalogIndex } from "./index";
import { snapshotSchema } from "./schema";

const raw = readFileSync(resolve(process.cwd(), "catalog/snapshot.json"), "utf8");
const snapshot = snapshotSchema.parse(JSON.parse(raw));
const catalog = CatalogIndex.fromSnapshot(snapshot);

describe("committed catalog", () => {
  it("has at least 1,000 routable endpoints and 1,000 canonical models", () => {
    expect(snapshot.counts.endpoints).toBeGreaterThanOrEqual(1_000);
    expect(snapshot.endpoints).toHaveLength(snapshot.counts.endpoints);
    expect(snapshot.models.length).toBeGreaterThanOrEqual(1_000);
    expect(snapshot.providers.length).toBeGreaterThan(50);
  });

  it("has no dangling references and no duplicate endpoint ids", () => {
    const providerIds = new Set(snapshot.providers.map((provider) => provider.id));
    const modelIds = new Set(snapshot.models.map((model) => model.id));
    const endpointIds = new Set<string>();
    for (const endpoint of snapshot.endpoints) {
      expect(providerIds.has(endpoint.providerId)).toBe(true);
      expect(modelIds.has(endpoint.modelId)).toBe(true);
      expect(endpointIds.has(endpoint.id)).toBe(false);
      endpointIds.add(endpoint.id);
    }
    for (const model of snapshot.models) {
      for (const alias of model.aliases) expect(catalog.resolveId(alias)).toBe(model.id);
    }
  });

  it("prices every endpoint in integer pico-USD", () => {
    for (const endpoint of snapshot.endpoints) {
      expect(Number.isInteger(endpoint.pricing.promptPico)).toBe(true);
      expect(Number.isInteger(endpoint.pricing.completionPico)).toBe(true);
      expect(endpoint.pricing.promptPico).toBeGreaterThanOrEqual(0);
    }
  });

  it("keeps license and attribution on the snapshot", () => {
    expect(snapshot.source.name).toBe("models.dev");
    expect(snapshot.source.license).toContain("MIT");
    expect(snapshot.source.attribution).toContain("models.dev");
  });

  it("indexes models, providers and aliases for routing", () => {
    const model = catalog.listModels()[0]!;
    expect(catalog.getModel(model.id)?.id).toBe(model.id);
    expect(catalog.getEndpoints(model.id).length).toBeGreaterThan(0);
    expect(catalog.getProvider(catalog.getEndpoints(model.id)[0]!.providerId)).toBeTruthy();
    expect(catalog.cheapestEndpoint(model.id)).toBeTruthy();
    expect(catalog.selectModels({ sizeClass: ["tiny"] }).length).toBeGreaterThan(10);
  });

  it("includes local providers for offline routing", () => {
    const local = snapshot.providers.filter((provider) => provider.kind === "local");
    expect(local.length).toBeGreaterThan(0);
    expect(snapshot.endpoints.some((endpoint) => endpoint.local === true)).toBe(true);
  });
});
