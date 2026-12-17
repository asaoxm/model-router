import type { CatalogExport, Endpoint, Model, Provider } from "@/lib/api/schemas";
import { buildXlsx, type XlsxCell, type XlsxSheet } from "./xlsx";

/**
 * Catalog downloads for Settings → Data & privacy.
 *
 * Every model in the snapshot is represented, and each row also carries the
 * provider option's own numbers, so a single table answers "what can I use,
 * where, and at what price". Models with no provider option still get a row.
 */

export const CATALOG_COLUMNS = [
  // Canonical model
  "model_id",
  "model_name",
  "author",
  "family",
  "tier",
  "model_context",
  "max_output",
  "input_modalities",
  "output_modalities",
  "open_weights",
  "capabilities",
  "aliases",
  "provider_count",
  "ready",
  "released_at",
  // Provider option
  "provider_id",
  "provider_name",
  "provider_model_id",
  "provider_context",
  "endpoint_max_output",
  "input_price_per_mtok",
  "output_price_per_mtok",
  "cache_read_price_per_mtok",
  "cache_write_price_per_mtok",
  "request_price_per_mtok",
  "quantization",
  "endpoint_status",
  "local",
  "latency_ms",
  "supported_parameters",
  "source_name",
  "source_confidence",
  "source_fetched_at",
] as const;

type Row = XlsxCell[];

/** One CSV row per provider option, so every model and endpoint is represented. */
export function catalogToCsv(exported: CatalogExport): string {
  const rows = catalogRows(exported);
  return [CATALOG_COLUMNS as readonly string[], ...rows]
    .map((row) => row.map(csvCell).join(","))
    .join("\r\n");
}

/** Two sheets: every model once, and every model/provider pairing. */
export function catalogToWorkbook(exported: CatalogExport): Uint8Array<ArrayBuffer> {
  const endpoints = groupEndpoints(exported);
  const models = new Map(exported.models.map((model) => [model.id, model]));

  const modelRows: Row[] = exported.models.map((model) => [
    model.id,
    model.name,
    model.author,
    model.family ?? null,
    model.tier,
    model.contextWindow,
    model.maxOutput,
    model.modalities?.input.join("|") ?? null,
    model.modalities?.output.join("|") ?? null,
    model.openWeights,
    model.capabilities.join("|"),
    model.aliases?.join("|") ?? null,
    model.providerCount,
    model.ready,
    releasedAt(model.releasedAt),
  ]);

  const endpointRows: Row[] = exported.endpoints.map((endpoint) => [
    ...modelCells(models.get(endpoint.modelId), endpoint.modelId),
    endpoint.providerId,
    endpoint.providerName,
    endpoint.providerModelId,
    endpoint.contextWindow,
    endpoint.maxCompletionTokens ?? null,
    endpoint.inputPricePerMTok,
    endpoint.outputPricePerMTok,
    endpoint.cacheReadPricePerMTok ?? null,
    endpoint.cacheWritePricePerMTok ?? null,
    endpoint.requestPricePerMTok ?? null,
    endpoint.quantization,
    endpoint.status,
    endpoint.local,
    endpoint.latencyMs,
    endpoint.supportedParameters?.join("|") ?? null,
    endpoint.source?.name ?? null,
    endpoint.source?.confidence ?? null,
    endpoint.source?.fetchedAt ?? null,
  ]);

  // A model with no provider option still belongs in the sheet.
  for (const [id, model] of models) {
    if (!endpoints.has(id)) {
      endpointRows.push([...modelCells(model, id), ...emptyCells(CATALOG_COLUMNS.length - MODEL_COLUMN_COUNT)]);
    }
  }

  const sheets: XlsxSheet[] = [
    {
      name: "Models",
      columns: [
        "model_id",
        "model_name",
        "author",
        "family",
        "tier",
        "model_context",
        "max_output",
        "input_modalities",
        "output_modalities",
        "open_weights",
        "capabilities",
        "aliases",
        "provider_count",
        "ready",
        "released_at",
      ],
      rows: modelRows,
    },
    { name: "Provider options", columns: [...CATALOG_COLUMNS], rows: endpointRows },
    { name: "Providers", columns: [...PROVIDER_COLUMNS], rows: exported.providers.map(providerRow) },
  ];

  return buildXlsx(sheets);
}

export function catalogFileName(exported: CatalogExport, extension: "json" | "csv" | "xlsx"): string {
  const version = exported.catalogVersion.replace(/[^a-zA-Z0-9._-]+/g, "-");
  return `modelrouter-catalog-${version}.${extension}`;
}

const MODEL_COLUMN_COUNT = 15;

const PROVIDER_COLUMNS = [
  "provider_id",
  "provider_name",
  "kind",
  "status",
  "key_set",
  "model_count",
  "base_url",
  "secret_name",
  "trains_on_data",
  "retention",
  "zdr",
] as const;

function providerRow(provider: Provider): Row {
  return [
    provider.id,
    provider.name,
    provider.kind,
    provider.status,
    provider.keySet,
    provider.modelCount,
    provider.baseUrl ?? null,
    provider.secretName,
    provider.dataPolicy?.trainsOnData ?? null,
    provider.dataPolicy?.retention ?? null,
    provider.dataPolicy?.zdr ?? null,
  ];
}

function catalogRows(exported: CatalogExport): Row[] {
  const models = new Map(exported.models.map((model) => [model.id, model]));
  const endpoints = groupEndpoints(exported);
  const rows: Row[] = exported.endpoints.map((endpoint) => endpointRow(models.get(endpoint.modelId), endpoint));

  // A model with no provider option is still part of the catalog.
  for (const model of exported.models) {
    if (!endpoints.has(model.id)) {
      rows.push([...modelCells(model, model.id), ...emptyCells(CATALOG_COLUMNS.length - MODEL_COLUMN_COUNT)]);
    }
  }
  return rows;
}

function endpointRow(model: Model | undefined, endpoint: Endpoint): Row {
  return [...modelCells(model, endpoint.modelId), ...endpointCells(endpoint)];
}

function modelCells(model: Model | undefined, modelId: string): Row {
  return [
    modelId,
    model?.name ?? null,
    model?.author ?? null,
    model?.family ?? null,
    model?.tier ?? null,
    model?.contextWindow ?? null,
    model?.maxOutput ?? null,
    model?.modalities?.input.join("|") ?? null,
    model?.modalities?.output.join("|") ?? null,
    model?.openWeights ?? null,
    model?.capabilities.join("|") ?? null,
    model?.aliases?.join("|") ?? null,
    model?.providerCount ?? null,
    model?.ready ?? null,
    releasedAt(model?.releasedAt),
  ];
}

function endpointCells(endpoint: Endpoint): Row {
  return [
    endpoint.providerId,
    endpoint.providerName,
    endpoint.providerModelId,
    endpoint.contextWindow,
    endpoint.maxCompletionTokens ?? null,
    endpoint.inputPricePerMTok,
    endpoint.outputPricePerMTok,
    endpoint.cacheReadPricePerMTok ?? null,
    endpoint.cacheWritePricePerMTok ?? null,
    endpoint.requestPricePerMTok ?? null,
    endpoint.quantization,
    endpoint.status,
    endpoint.local,
    endpoint.latencyMs,
    endpoint.supportedParameters?.join("|") ?? null,
    endpoint.source?.name ?? null,
    endpoint.source?.confidence ?? null,
    endpoint.source?.fetchedAt ?? null,
  ];
}

function groupEndpoints(exported: CatalogExport): Map<string, Endpoint[]> {
  const grouped = new Map<string, Endpoint[]>();
  for (const endpoint of exported.endpoints) {
    const list = grouped.get(endpoint.modelId);
    if (list) list.push(endpoint);
    else grouped.set(endpoint.modelId, [endpoint]);
  }
  return grouped;
}

/** Timestamps arrive in milliseconds; 0 means the source had no release date. */
function releasedAt(value: number | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function emptyCells(count: number): Row {
  return Array.from({ length: Math.max(0, count) }, () => null);
}

function csvCell(value: XlsxCell): string {
  if (value === null || value === undefined) return "";
  let text = String(value);
  // Keep spreadsheet clients from interpreting catalog text as a formula.
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
