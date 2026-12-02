/**
 * Opt-in local runtime discovery for prior labels.
 *
 *   npm run prior:collect -- --from-ollama
 *
 * This records **availability only** (which models a local Ollama exposes) and
 * never fabricates benchmark results: measuring quality needs the gateway
 * executor, which is not built. Training uses this file only when it exists.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { hashValue } from "../server/core/rng";

interface OllamaTag {
  name?: string;
  model?: string;
  size?: number;
  digest?: string;
  modified_at?: string;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (!args.includes("--from-ollama")) {
    console.error("Usage: npm run prior:collect -- --from-ollama");
    process.exit(2);
  }

  const endpoint = (process.env.OLLAMA_URL ?? "http://127.0.0.1:11434").replace(/\/$/, "");
  let payload: { models?: OllamaTag[] };
  try {
    const response = await fetch(`${endpoint}/api/tags`, { signal: AbortSignal.timeout(1_500) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    payload = (await response.json()) as { models?: OllamaTag[] };
  } catch (error) {
    console.error(`Ollama is not reachable at ${endpoint}: ${(error as Error).message}`);
    console.error("Nothing was written. Start Ollama, or skip this step: training does not require it.");
    process.exit(2);
  }

  const models = (payload.models ?? [])
    .map((tag) => ({
      name: tag.name ?? tag.model ?? "",
      sizeBytes: typeof tag.size === "number" ? tag.size : null,
      digest: tag.digest ?? null,
      modifiedAt: tag.modified_at ?? null,
    }))
    .filter((tag) => tag.name.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name));

  const artifact = {
    version: "local-runtimes.v1",
    fetchedAt: new Date().toISOString(),
    endpoint,
    models,
    contentHash: hashValue({ endpoint, models }),
    note: "Availability only. These are not benchmark results and carry no accuracy label.",
  };

  const path = resolve(process.cwd(), "catalog/research/local-runtimes.json");
  writeFileSync(path, `${JSON.stringify(artifact, null, 2)}\n`);
  console.log(`[prior] ${models.length} local model(s) recorded at ${path}`);
  console.log("[prior] availability is not a label; no benchmark results were invented.");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
