/**
 * Local catalog export. Writes every model, provider option and provider from
 * the committed snapshot, with no server, no browser and no Cloudflare.
 *
 *   npm run catalog:export                       # Excel, into ./exports/
 *   npm run catalog:export -- --format csv
 *   npm run catalog:export -- --format json --out models.json
 *
 * The document is built by the same code as `GET /admin/api/catalog/export`,
 * and CSV/XLSX use the console's own writers, so a local file matches what the
 * Settings download produces. A provider counts as "ready" when a local runtime
 * is listed or its key environment variable is set.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { loadCatalogIndex } from "../server/catalog/load";
import { buildCatalogExport } from "../server/gateway/catalog-api";
import { catalogFileName, catalogToCsv, catalogToWorkbook } from "../src/lib/catalog-export";

type Format = "json" | "csv" | "xlsx";

function main(): void {
  const argv = process.argv.slice(2);
  const format = parseFormat(valueFor(argv, "--format"));
  const out = valueFor(argv, "--out");
  const catalogPath = process.env.CATALOG_PATH ?? resolve(process.cwd(), "catalog/snapshot.json");

  if (!existsSync(catalogPath)) {
    fail(`No catalog at ${catalogPath}. Run \`npm run catalog:sync\` first.`);
  }

  const overlay = process.env.ROUTING_RESEARCH_PATH ?? (process.env.CATALOG_PATH ? null : resolve("catalog/research/routing-catalog.json"));
  const catalog = loadCatalogIndex(readFileSync(catalogPath, "utf8"), overlay && existsSync(overlay) ? readFileSync(overlay, "utf8") : undefined);
  const configured = new Set<string>();
  for (const provider of catalog.listProviders()) {
    if (provider.kind === "local") {
      configured.add(provider.id);
    } else if (provider.auth.envVar && process.env[provider.auth.envVar]) {
      configured.add(provider.id);
    }
  }

  const exported = buildCatalogExport(catalog, configured, Date.now());
  const target = out ?? resolve(process.cwd(), "exports", catalogFileName(exported, format));
  mkdirSync(dirname(target), { recursive: true });

  if (format === "csv") {
    writeFileSync(target, catalogToCsv(exported));
  } else if (format === "xlsx") {
    writeFileSync(target, catalogToWorkbook(exported));
  } else {
    writeFileSync(target, `${JSON.stringify(exported, null, 2)}\n`);
  }

  const { models, endpoints, providers } = exported.counts;
  console.log(
    `Wrote ${target} (${models.toLocaleString()} models, ${endpoints.toLocaleString()} provider options, ${providers.toLocaleString()} providers, ${format.toUpperCase()}).`,
  );
}

function parseFormat(value: string | undefined): Format {
  if (!value || value === "xlsx") return "xlsx";
  if (value === "csv" || value === "json") return value;
  fail(`Unknown format "${value}". Use json, csv or xlsx.`);
}

function valueFor(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

main();
