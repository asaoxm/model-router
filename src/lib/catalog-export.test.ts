import { describe, expect, it } from "vitest";
import { CATALOG_COLUMNS, catalogFileName, catalogToCsv, catalogToWorkbook } from "./catalog-export";
import type { CatalogExport } from "./api/schemas";
import { readZip } from "@/test/zip";

const sample: CatalogExport = {
  exportedAt: 1_700_000_000_000,
  catalogVersion: "test-1",
  generatedAt: 1_700_000_000_000,
  source: { name: "models.dev", url: "https://models.dev/api.json", license: "MIT", attribution: "test" },
  counts: { providers: 1, models: 1, endpoints: 1 },
  providers: [
    {
      id: "local",
      name: "Local",
      kind: "local",
      status: "ready",
      keySet: true,
      keyTail: null,
      modelCount: 1,
      docsUrl: null,
      secretName: null,
      baseUrl: "http://127.0.0.1:11434/v1",
      dataPolicy: { trainsOnData: false, retention: "none", zdr: true },
    },
  ],
  models: [
    {
      id: "acme/quote-model",
      author: "acme",
      slug: "quote-model",
      name: 'Quote, "Model"',
      description: null,
      contextWindow: 8192,
      maxOutput: 4096,
      capabilities: ["tools", "json"],
      inputPricePerMTok: 0,
      outputPricePerMTok: 0,
      providerCount: 1,
      ready: true,
      tier: "small",
      releasedAt: 1_693_000_000_000,
      family: "quote",
      modalities: { input: ["text", "image"], output: ["text"] },
      openWeights: true,
      aliases: ["quote-model-v1"],
    },
  ],
  endpoints: [
    {
      id: "acme/quote-model::local",
      modelId: "acme/quote-model",
      providerId: "local",
      providerName: "Local",
      providerModelId: "quote-model",
      contextWindow: 8192,
      inputPricePerMTok: 0,
      outputPricePerMTok: 0,
      quantization: null,
      status: "ready",
      local: true,
      latencyMs: 120,
      maxCompletionTokens: 4096,
      cacheReadPricePerMTok: 0.1,
      supportedParameters: ["tools", "response_format"],
      source: { name: "models.dev", confidence: "high", fetchedAt: "2026-01-01T00:00:00.000Z" },
    },
  ],
};

describe("catalogToCsv", () => {
  it("writes one header and one row per provider option", () => {
    const csv = catalogToCsv(sample);
    const [header, row] = csv.split("\r\n");
    expect(header!.split(",")).toHaveLength(CATALOG_COLUMNS.length);
    expect(header).toContain("provider_model_id");
    expect(header).toContain("cache_read_price_per_mtok");
    expect(row).toContain("acme/quote-model");
    expect(row).toContain("tools|json");
    expect(row).toContain("quote-model");
    expect(row).toContain("text|image");
    expect(row).toContain("2023-08-25T21:46:40.000Z");
  });

  it("quotes commas and embedded quotes", () => {
    const csv = catalogToCsv(sample);
    expect(csv).toContain('"Quote, ""Model"""');
  });

  it("still emits a header when there are no endpoints", () => {
    const csv = catalogToCsv({ ...sample, endpoints: [], counts: { ...sample.counts, endpoints: 0 } });
    // The model keeps its row even though it has no provider option.
    expect(csv.split("\r\n")).toHaveLength(2);
  });
});

describe("catalogToWorkbook", () => {
  it("writes Models, Provider options and Providers sheets", () => {
    const entries = readZip(catalogToWorkbook(sample));
    expect(Object.keys(entries)).toEqual(
      expect.arrayContaining([
        "xl/workbook.xml",
        "xl/styles.xml",
        "xl/worksheets/sheet1.xml",
        "xl/worksheets/sheet2.xml",
        "xl/worksheets/sheet3.xml",
      ]),
    );
    const workbook = entries["xl/workbook.xml"]!;
    expect(workbook).toContain('name="Models"');
    expect(workbook).toContain('name="Provider options"');
    expect(workbook).toContain('name="Providers"');
    // Header row is styled bold and frozen.
    expect(entries["xl/worksheets/sheet1.xml"]).toContain('s="1"');
    expect(entries["xl/worksheets/sheet1.xml"]).toContain('state="frozen"');
    expect(entries["xl/worksheets/sheet1.xml"]).toContain("Quote, &quot;Model&quot;");
  });

  it("keeps prices numeric so spreadsheets can sum them", () => {
    const entries = readZip(catalogToWorkbook(sample));
    expect(entries["xl/worksheets/sheet2.xml"]).toContain('<c r="U2" s="0"><v>0</v></c>');
  });
});

describe("catalogFileName", () => {
  it("sanitizes the catalog version", () => {
    expect(catalogFileName({ ...sample, catalogVersion: "2026/11 snapshot" }, "xlsx")).toBe(
      "modelrouter-catalog-2026-11-snapshot.xlsx",
    );
  });
});
