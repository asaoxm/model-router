# 0009 — Excel catalog export and complete export fields

Date: 2026-11-23
Status: accepted
Supersedes part of [0007](0007-catalog-export.md).

## Context

0007 added `GET /admin/api/catalog/export` plus a Settings download in JSON and
CSV. Two gaps remained: the console shapes dropped catalog detail the snapshot
already held (`family`, modalities, open weights, aliases, cache and per-request
prices, supported parameters, endpoint source, provider base URL and data
policy), and spreadsheets are the format people actually sort and filter in.
Building a `.xlsx` needed either a large workbook dependency or a custom writer.

During the same session the console was upgraded from Next.js 16.4.2 to 16.4.6
for a published security advisory (`npm audit` now reports 0 vulnerabilities;
`glob` is pinned to `^14.0.6` for `@opennextjs/cloudflare` via an override
instead of the breaking downgrade npm suggested).

## Decision

1. **The export contract carries the full snapshot detail.** `modelSchema`,
   `endpointSchema` and `providerSchema` gain optional fields, so older payloads
   stay valid and the mock catalog can opt in. `server/gateway/catalog-api.ts`
   populates them in the shared console mappers used by both listings and the
   export. Nothing in the contract exposes a key: `secretName` is still a variable
   name only.
2. **XLSX is generated in the browser with no dependency.** `src/lib/xlsx.ts`
   writes the SpreadsheetML parts and zips them with the store method (CRC32,
   no compression). This keeps a ~500 kB workbook library out of the client
   bundle and adds no supply-chain surface. It works in Workers and the browser
   because it uses only `TextEncoder`, `DataView` and typed arrays.
3. **The workbook has three sheets:** `Models` (one row per canonical model),
   `Provider options` (one row per provider offering, with model columns
   repeated) and `Providers`. Prices and limits are numeric cells so they can be
   summed; the header row is bold and frozen; tab names are sanitized to Excel's
   31-character limit.
4. **CSV keeps one row per provider option** with the same columns as the
   workbook's `Provider options` sheet, and still emits a row for a model with no
   provider option. Formula-like text is prefixed with `'` as before.
5. **Settings → Data & privacy keeps ownership of the download.** The format
   selector offers Excel (default), CSV and JSON, and the filename is
   `modelrouter-catalog-<catalogVersion>.<ext>`.
6. **Mock mode fills the new fields** from the deterministic catalog so the
   mock-first console exercises the same columns as the gateway.

## Consequences

- A 1,200-model / 3,074-option export is about 7.6 MB as XLSX before
  compression and is built per request without caching. That is acceptable for a
  manual download; streaming or server-side generation would be the next step if
  the catalog grows by an order of magnitude.
- The workbook was validated structurally in unit tests (parts, well-formedness,
  escaping, numeric cells) and by opening a real download with `openpyxl`
  (1201 / 3075 / 40 rows across the three sheets).
- The export now depends on the catalog API populating the optional fields. Any
  new catalog field should be added to `CATALOG_COLUMNS` and both spreadsheet
  projections at once.
