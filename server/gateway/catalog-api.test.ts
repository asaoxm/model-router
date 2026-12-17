import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { fixedClock } from "../core/clock";
import { loadConfig } from "../config/config";
import { CatalogIndex } from "../catalog/index";
import { parseCatalogSnapshot } from "../catalog/load";
import type { CatalogModel } from "../catalog/schema";
import { defaultPolicy } from "../router/policy";
import { ProfileIndex } from "../research/index";
import { MemoryAdminStore } from "./admin-store";
import { MemoryBenchStore } from "../bench/core/memory";
import { BenchEngine } from "../bench/engine/engine";
import { createApp } from "./app";
import { createCatalogApi } from "./catalog-api";
import { catalogExportSchema, modelPageSchema, modelSchema, providerSchema, traceSchema } from "../../src/lib/api/schemas";

const snapshot = parseCatalogSnapshot(readFileSync(resolve(process.cwd(), "catalog/snapshot.json"), "utf8"));
const catalog = CatalogIndex.fromSnapshot(snapshot);
const allProviders = new Set(snapshot.providers.map((provider) => provider.id));

function harness(withCatalog = true) {
  const clock = fixedClock(1_700_000_000_000);
  const config = loadConfig({ env: { ADMIN_TOKEN: "" } });
  const admin = new MemoryAdminStore(clock);
  const bench = new MemoryBenchStore();
  const engine = new BenchEngine({
    store: bench,
    clock,
    executor: { execute: async () => Promise.reject(new Error("not wired")) },
    versions: { catalogVersion: "test", gatewayVersion: "test", policyVersion: null },
    delay: async () => {},
  });
  const app = createApp({
    config,
    admin,
    bench,
    engine,
    clock,
    versions: { catalogVersion: snapshot.version, gatewayVersion: "test", policyVersion: null },
    catalog: { version: snapshot.version, size: snapshot.counts.endpoints, updatedAt: snapshot.generatedAt, loaded: withCatalog },
    routing: {
      catalog: withCatalog ? catalog : null,
      policy: defaultPolicy(),
      configuredProviders: withCatalog ? allProviders : new Set(),
    },
  });
  return { app, clock };
}

describe("OpenRouter model endpoints", () => {
  const model = catalog.listModels()[0]!;
  const [author, ...slugParts] = model.id.split("/");
  const slug = slugParts.join("/");

  it("returns a model by author and slug", async () => {
    const { app } = harness();
    const response = await app.request(`/api/v1/model/${author}/${slug}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { id: string; context_length: number } };
    expect(body.data.id).toBe(model.id);
    expect(body.data.context_length).toBe(model.contextLength);
  });

  it("resolves routing variants to the base model", async () => {
    const { app } = harness();
    const response = await app.request(`/api/v1/model/${author}/${slug}:nitro`);
    expect(response.status).toBe(200);
    expect(((await response.json()) as { data: { id: string } }).data.id).toBe(model.id);
  });

  it("404s for an unknown model and an absent catalog variant", async () => {
    const { app } = harness();
    expect((await app.request("/api/v1/model/nope/missing")).status).toBe(404);
    expect((await app.request(`/api/v1/model/${author}/${slug}:extended`)).status).toBe(404);
  });

  it("lists provider endpoints, and an empty list for an unknown model", async () => {
    const { app } = harness();
    const response = await app.request(`/api/v1/models/${author}/${slug}/endpoints`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { id: string; endpoints: Array<{ provider_name: string; pricing: { prompt: string } }> };
    };
    const expected = catalog.getEndpoints(model.id);
    expect(body.data.id).toBe(model.id);
    expect(body.data.endpoints).toHaveLength(expected.length);
    expect(body.data.endpoints[0]!.provider_name).toBeTruthy();
    expect(typeof body.data.endpoints[0]!.pricing.prompt).toBe("string");

    const missing = (await (await app.request("/api/v1/models/nope/missing/endpoints")).json()) as {
      data: { id: string; endpoints: unknown[] };
    };
    expect(missing.data.id).toBe("nope/missing");
    expect(missing.data.endpoints).toEqual([]);
  });
});

describe("admin model catalog", () => {
  it("allows the exact browser loopback origin after Next normalizes the internal host", async () => {
    const { app } = harness();
    const send = (origin: string) => app.request("http://localhost:3014/admin/api/routing/recommend", {
      method: "POST",
      headers: { "content-type": "application/json", origin, host: "127.0.0.1:3014" },
      body: JSON.stringify({ prompt: "hi" }),
    });
    expect((await send("http://127.0.0.1:3014")).status).toBe(200);
    expect((await send("http://127.0.0.1:9999")).status).toBe(403);
    expect((await send("https://example.com")).status).toBe(403);
  });

  it("pages through all 1,700+ canonical models", async () => {
    const { app } = harness();
    const response = await app.request("/admin/api/models?limit=5&cursor=0");
    expect(response.status).toBe(200);
    const page = modelPageSchema.parse(await response.json());
    expect(page.items).toHaveLength(5);
    expect(page.total).toBe(snapshot.counts.models);
    expect(page.nextCursor).toBe("5");

    const next = modelPageSchema.parse(await (await app.request(`/admin/api/models?limit=5&cursor=${page.nextCursor}`)).json());
    expect(next.items[0]!.id).not.toBe(page.items[0]!.id);
  });

  it("filters by capability, provider and free price", async () => {
    const { app } = harness();
    const tools = modelPageSchema.parse(await (await app.request("/admin/api/models?tools=1&limit=3")).json());
    expect(tools.items.every((model) => model.capabilities.includes("tools"))).toBe(true);

    const provider = snapshot.providers[0]!.id;
    const byProvider = modelPageSchema.parse(
      await (await app.request(`/admin/api/models?provider=${encodeURIComponent(provider)}&limit=3`)).json(),
    );
    expect(byProvider.total).toBeGreaterThan(0);

    const free = modelPageSchema.parse(await (await app.request("/admin/api/models?free=1&limit=3")).json());
    expect(free.items.every((model) => model.inputPricePerMTok === 0 && model.outputPricePerMTok === 0)).toBe(true);
  });

  it("returns a model and its provider endpoints", async () => {
    const { app } = harness();
    const model = catalog.listModels().find((entry) => entry.id.includes("/"))!;
    const response = await app.request(`/admin/api/models/${encodeURIComponent(model.id)}`);
    expect(response.status).toBe(200);
    expect(modelSchema.parse(await response.json()).id).toBe(model.id);

    const endpoints = await app.request(`/admin/api/models/${encodeURIComponent(model.id)}/endpoints`);
    expect(endpoints.status).toBe(200);
    const list = (await endpoints.json()) as unknown[];
    expect(list.length).toBe(catalog.getEndpoints(model.id).length);
  });

  it("lists providers with key state and model counts", async () => {
    const { app } = harness();
    const response = await app.request("/admin/api/providers");
    expect(response.status).toBe(200);
    const providers = (await response.json()) as unknown[];
    expect(providers).toHaveLength(snapshot.counts.providers);
    for (const provider of providers.slice(0, 5)) {
      expect(() => providerSchema.parse(provider)).not.toThrow();
      expect((provider as { modelCount: number }).modelCount).toBeGreaterThan(0);
    }
  });

  it("exports the complete catalog as one self-contained document", async () => {
    const { app, clock } = harness();
    const response = await app.request("/admin/api/catalog/export");
    expect(response.status).toBe(200);

    const payload = catalogExportSchema.parse(await response.json());
    expect(payload.exportedAt).toBe(clock.now());
    expect(payload.counts).toEqual({
      providers: snapshot.counts.providers,
      models: snapshot.counts.models,
      endpoints: snapshot.counts.endpoints,
    });
    expect(payload.models).toHaveLength(snapshot.counts.models);
    expect(payload.endpoints).toHaveLength(snapshot.counts.endpoints);
    expect(payload.providers).toHaveLength(snapshot.counts.providers);
    expect(payload.models[0]!.capabilities).toBeInstanceOf(Array);
    expect(payload.endpoints[0]!.providerName).toBeTruthy();
  });

  it("refuses a catalog export until the snapshot is loaded", async () => {
    const { app } = harness(false);
    expect((await app.request("/admin/api/catalog/export")).status).toBe(503);
  });

  it("still renders an empty catalog instead of failing", async () => {
    const { app } = harness(false);
    const page = modelPageSchema.parse(await (await app.request("/admin/api/models")).json());
    expect(page).toEqual({ items: [], total: 0, nextCursor: null });
    const explain = await app.request("/admin/api/routing/explain", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "router/large" }),
    });
    expect(explain.status).toBe(503);
  });
});

describe("routing explain", () => {
  it("returns a console-compatible trace for a virtual model", async () => {
    const { app } = harness();
    const response = await app.request("/admin/api/routing/explain", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "router/large" }),
    });
    expect(response.status).toBe(200);
    const trace = traceSchema.parse(await response.json());
    expect(trace.selected.tier).toBe("large");
    expect(trace.fallbacks.length).toBeLessThanOrEqual(3);
    expect(trace.selected.providerName.length).toBeGreaterThan(0);
  });

  it("applies rules from the default policy", async () => {
    const { app } = harness();
    const response = await app.request("/admin/api/routing/explain", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "router/rules", messages: [{ role: "user", content: "hi" }] }),
    });
    const trace = traceSchema.parse(await response.json());
    expect(trace.rulesApplied).toContain("short-simple");
    expect(trace.signals).toContain("short");
  });

  it("returns a byte-identical explain trace for the same request", async () => {
    const { app } = harness();
    const body = JSON.stringify({ model: "router/rules", messages: [{ role: "user", content: "hi" }] });
    const call = () =>
      app.request("/admin/api/routing/explain", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
    const first = await (await call()).text();
    const second = await (await call()).text();
    expect(second).toBe(first);
  });

  it("reports unknown models as 404", async () => {
    const { app } = harness();
    const response = await app.request("/admin/api/routing/explain", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "acme/definitely-not-a-model" }),
    });
    expect(response.status).toBe(404);
  });

  it("explains virtual routes with zero configured providers", async () => {
    const clock = fixedClock(1_700_000_000_000);
    const app = createCatalogApi({
      clock,
      routing: { catalog, policy: defaultPolicy(), configuredProviders: new Set() },
    });
    const response = await app.request("/admin/api/routing/explain", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "router/rules", messages: [{ role: "user", content: "hi" }] }),
    });
    expect(response.status).toBe(200);
    const trace = traceSchema.parse(await response.json());
    expect(trace.selected.modelId.length).toBeGreaterThan(0);
  });
});

describe("OpenRouter-compatible model listing", () => {
  it("lists every catalog model and can filter to configured providers", async () => {
    const { app } = harness();
    const all = (await (await app.request("/api/v1/models?output_modalities=all&limit=1000")).json()) as {
      data: { id: string; pricing: { prompt: string } }[];
      total: number;
    };
    expect(all.total).toBe(snapshot.counts.models);
    expect(all.data).toHaveLength(1000);
    expect(all.data[0]!.id).toBeTruthy();
    expect(typeof all.data[0]!.pricing.prompt).toBe("string");

    const available = (await (await app.request("/api/v1/models?available=true&limit=10")).json()) as { data: unknown[]; total: number };
    expect(available.data.length).toBeGreaterThan(0);
    expect(available.total).toBeLessThanOrEqual(all.total);
  });

  it("keeps counts and paginated list totals consistent with an OR modality filter", async () => {
    const { app } = harness();
    const count = async (modalities: string) => {
      const res = await app.request(`/api/v1/models/count?output_modalities=${modalities}`);
      expect(res.status).toBe(200);
      return (await res.json() as { data: { count: number } }).data.count;
    };
    const image = await count("image");
    const text = await count("text");
    const either = await count("text,image");
    expect(either).toBeGreaterThan(Math.max(image, text));
    expect(either).toBeLessThan(image + text);
    expect(await count("all")).toBe(snapshot.counts.models);

    const page = async (path: string) => {
      const res = await app.request(path);
      expect(res.status).toBe(200);
      return await res.json() as { data: Array<{ id: string }>; total_count: number; links: { next: string | null } };
    };
    const first = await page("/api/v1/models?output_modalities=text,image&limit=1");
    expect(first.total_count).toBe(either);
    expect(first.links.next).toBe("/api/v1/models?output_modalities=text%2Cimage&limit=1&offset=1");
    const second = await page(first.links.next!);
    expect(second.data[0]!.id).not.toBe(first.data[0]!.id);
    expect((await page("/api/v1/models?output_modalities=image")).data).toHaveLength(image);
  });

  it("returns typed errors for invalid public query inputs", async () => {
    const { app } = harness();
    for (const path of [
      "/api/v1/models/count?output_modalities=all,text",
      "/api/v1/models?output_modalities=unknown",
      "/api/v1/models?limit=1001",
      "/api/v1/models?offset=-1",
    ]) {
      const response = await app.request(path);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "invalid_request_error" } });
    }
  });

  it("uses a verified embedding fact in both discovery filtering and serialization", async () => {
    const model: CatalogModel = {
      ...snapshot.models[0]!,
      modalities: { input: ["text"], output: ["text"] },
      research: { id: "embedding-test", facts: { output_embedding: true }, scores: {}, sources: [] },
    };
    const catalog = CatalogIndex.fromSnapshot({
      ...snapshot,
      models: [model],
      providers: [], endpoints: [],
      counts: { models: 1, providers: 0, endpoints: 0 },
    });
    const app = createCatalogApi({
      clock: fixedClock(0),
      routing: { catalog, policy: defaultPolicy(), configuredProviders: new Set() },
    });
    const defaultList = await app.request("/api/v1/models");
    expect(await defaultList.json()).toMatchObject({ data: [], total_count: 0 });
    const embeddingList = await app.request("/api/v1/models?output_modalities=embeddings");
    expect(await embeddingList.json()).toMatchObject({
      data: [{ id: model.id, architecture: { modality: "text->embeddings", output_modalities: ["embeddings"] } }],
      total_count: 1,
    });
  });

  it("orders benchmark-backed flagship models first by default and demotes synthetic tilde entries", async () => {
    const research = ProfileIndex.parse(readFileSync(resolve(process.cwd(), "catalog/research/index.json"), "utf8"));
    const app = createCatalogApi({
      clock: fixedClock(0),
      routing: { catalog, policy: defaultPolicy(), configuredProviders: allProviders, research },
    });
    const res = await app.request("/api/v1/models?limit=12");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Array<{ id: string }>; total_count: number };
    expect(body.data).toHaveLength(12);
    expect(body.data.some((model) => model.id.startsWith("~"))).toBe(false);
    expect(body.data[0]?.id).toBe("openai/o3-pro");
  });

  it("filters by capability with distinct page-1 category leaders and rejects invalid capability names", async () => {
    const research = ProfileIndex.parse(readFileSync(resolve(process.cwd(), "catalog/research/index.json"), "utf8"));
    const app = createCatalogApi({
      clock: fixedClock(0),
      routing: { catalog, policy: defaultPolicy(), configuredProviders: allProviders, research },
    });
    const pageSets: string[][] = [];
    for (const path of [
      "/api/v1/models?limit=6",
      "/api/v1/models?capability=tools&limit=6",
      "/api/v1/models?capability=json&limit=6",
      "/api/v1/models?capability=reasoning&limit=6",
      "/api/v1/models?capability=vision&limit=6",
    ]) {
      const first = await app.request(path);
      expect(first.status).toBe(200);
      const body = (await first.json()) as {
        data: Array<{ id: string }>;
        total_count: number;
      };
      expect(body.total_count).toBeGreaterThan(0);
      expect(body.data).toHaveLength(6);
      expect(body.data.every((model) => !model.id.startsWith("~"))).toBe(true);
      pageSets.push(body.data.map((model) => model.id));
    }

    const uniqueAll = new Set(pageSets.flat());
    expect(uniqueAll.size).toBe(30);

    const { app: fullApp } = harness();
    const invalid = await fullApp.request("/api/v1/models?capability=telepathy");
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ error: { code: "invalid_request_error" } });
  });
});
