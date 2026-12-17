# 0007 — Complete catalog export and routing metadata in the playground

Date: 2026-11-10
Status: accepted (format and field additions superseded by 0009)

## Context

The playground still has no local model runtime, so model choice and the
"Why this model?" trace are the only static-routing signals a user sees. The
picker showed only a slug, an author and a key badge, which is not enough to
choose on price, context, tier or capabilities. There was also no way to take
the catalog out of the console for inspection or offline use.

## Decision

1. **`GET /admin/api/catalog/export` returns one self-contained JSON document.**
   It contains every canonical model, every provider offering and every
   provider, plus `catalogVersion`, `generatedAt`, `source`, `exportedAt` and
   counts. It deliberately ignores list filters, pagination and the
   `ready` filter: an export is the whole catalog, not the current view.
2. **The export uses the console shapes.** `providerSchema`, `modelSchema` and
   `endpointSchema` are shared by the API, the mocks and the Settings download,
   so a downloaded file can be validated with the same contract as live data.
   Provider keys are never included; `secretName` only names the environment
   variable.
3. **Settings → Data & privacy owns the download.** The existing "Export data"
   action is unchanged; a format selector and "Export catalog" download
   `modelrouter-catalog-<catalogVersion>.json` or `.csv` and report failure
   through the snackbar. JSON is the full document. CSV keeps the same data but
   writes one row per provider option, which is the useful shape for sorting and
   filtering in a spreadsheet. In mock mode the MSW handler builds the same JSON
   document from the deterministic catalog.
4. **The model picker shows routing-relevant metadata.** Rows now include tier,
   context window, input/output price per 1M tokens, provider count and
   capability icons, in addition to the ready badge. The data already existed in
   the model contract; this is presentation, not a new catalog source.

## Consequences

- The export can be large (the committed catalog is 1,711 models and 7,310
  endpoints); the response is built per request and is not cached. CSV conversion
  happens in the browser, so the gateway does not duplicate the serialization.
- `catalog/export` returns 503 until a snapshot is loaded, matching
  `/admin/api/routing/explain`.
- The playground remains honest about static routing without pretending to have
  live endpoint latency: provider counts and prices come from the catalog, while
  served-model latency and cost still come from the request record.
