/**
 * Eval harness CLI for prompts and uploaded docs.
 *
 * Usage:
 *   npm run eval:prior -- <file-or-dir> [--model router/best] [--docs-dir <dir>] [--corpus <jsonl>]
 *
 * Input forms:
 *  - plain text file: treated as the primary prompt
 *  - directory: .md, .json, .txt, .csv, and code files are read as uploaded
 *    documents and normalized by the analyzer
 *  - --corpus: JSONL corpus file using the existing eval schema
 *
 * This does analysis and routing planning only. It does not call providers and
 * does not persist prompts.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { loadCatalogIndex } from "../server/catalog/load";
import { ProfileIndex } from "../server/research/index";
import { defaultPolicy, loadPolicy } from "../server/router/policy";
import { runEval } from "../server/router/prior/eval/run";
import { analyzeContext, type Document } from "../server/router/prior/eval/analyze";
import { parsePriorArtifact } from "../server/router/prior/artifact";
import type { TaskType } from "../server/router/classify";


function main(): void {
  const argv = process.argv.slice(2);
  const requireCatalog = true;

  function parseArgValue(name: string): string | undefined {
    const eqIdx = argv.findIndex((arg) => arg.startsWith(name + "="));
    if (eqIdx >= 0) return argv[eqIdx]!.slice(name.length + 1);
    const flagIdx = argv.findIndex((arg) => arg === name);
    if (flagIdx >= 0 && flagIdx + 1 < argv.length && !argv[flagIdx + 1]!.startsWith("--")) {
      return argv[flagIdx + 1];
    }
    return undefined;
  }

  const modelArg = parseArgValue("--model");
  const docsDirArg = parseArgValue("--docs-dir");
  const corpusArg = parseArgValue("--corpus");
  const policyArg = parseArgValue("--policy");

  const primaryPath = argv.find((arg) => !arg.startsWith("--"));
  const corpusPath = corpusArg ?? null;
  const docsPath = docsDirArg ?? primaryPath;

  if (!docsPath && !corpusPath) {
    console.error("Usage: npm run eval:prior -- <file-or-dir> [--model router/best] [--docs-dir <dir>] [--corpus <jsonl>] [--policy <yaml>]");
    process.exit(2);
  }

  const catalogPath = process.env.CATALOG_PATH ?? resolve(process.cwd(), "catalog/snapshot.json");
  if (requireCatalog && !existsSync(catalogPath)) {
    console.error(`No catalog at ${catalogPath}. Run \`npm run catalog:sync\` first.`);
    process.exit(2);
  }

  const catalog = loadCatalogIndex(readFileSync(catalogPath, "utf8"));
  const policyPath = policyArg?.split("=")[1] ?? resolve(process.cwd(), "routing.config.yaml");
  const policy = existsSync(policyPath) ? loadPolicy(readFileSync(policyPath, "utf8")) : defaultPolicy();

  const researchPath = resolve(process.cwd(), "catalog/research/index.json");
  const research = existsSync(researchPath) ? ProfileIndex.parse(readFileSync(researchPath, "utf8")) : undefined;

  const priorPath = resolve(process.cwd(), "catalog/research/router-prior.v1.json");
  const priorText = existsSync(priorPath) ? readFileSync(priorPath, "utf8") : undefined;

  const model = (modelArg?.split("=")[1] ?? "router/best").trim();

  if (corpusPath && existsSync(corpusPath)) {
    const corpusText = readFileSync(corpusPath, "utf8");
    const lines = corpusText.split("\n").filter((line) => line.trim().length > 0);
    const parsedPrior = priorText ? parsePriorArtifact(priorText) : undefined;
    const result = lines.map((line) => {
      const parsed = JSON.parse(line);
      return runOne({
        catalog,
        policy,
        research,
        priorArtifact: parsedPrior,
        model,
        primary: parsed.text ?? "",
        documents: parsed.documents as Document[] | undefined,
        taskOverride: parsed.taskType as TaskType | undefined,
      });
    });
    printResults(result);
    return;
  }

  const priorArtifact = priorText ? parsePriorArtifact(priorText) : undefined;
  let primary = "";
  let documents: Document[] = [];
  const loadedDirs = new Set<string>();
  if (primaryPath && existsSync(primaryPath)) {
    if (statSync(primaryPath).isDirectory()) {
      documents = loadDocumentsFromDir(primaryPath);
      loadedDirs.add(resolve(primaryPath));
    } else {
      primary = readFileSync(primaryPath, "utf8");
    }
  }
  if (docsPath && existsSync(docsPath) && statSync(docsPath).isDirectory()) {
    const resolvedDocsPath = resolve(docsPath);
    if (!loadedDirs.has(resolvedDocsPath)) {
      documents = documents.concat(loadDocumentsFromDir(docsPath));
    }
  }

  const result = runOne({
    catalog,
    policy,
    research,
    priorArtifact,
    model,
    primary,
    documents,
  });
  printResult(result);
}

function runOne(input: {
  catalog: ReturnType<typeof loadCatalogIndex>;
  policy: ReturnType<typeof loadPolicy>;
  research: ReturnType<typeof ProfileIndex.parse> | undefined;
  priorArtifact?: import("../server/router/prior/artifact").PriorArtifact;
  model: string;
  primary: string;
  documents?: Document[];
  taskOverride?: string;
}) {
  return runEval({
    catalog: input.catalog,
    policy: input.policy,
    research: input.research,
    priorArtifact: input.priorArtifact,
    request: {
      model: input.model,
      primary: input.primary,
      documents: input.documents,
      taskOverride: input.taskOverride as TaskType | undefined,
    },
  });
}

function printResult(result: ReturnType<typeof runEval>): void {
  console.log("=== Analyzed context ===");
  console.log(`taskType: ${result.taskType}`);
  console.log(`category: ${result.category}`);
  console.log(`combinedTokenEstimate: ${result.context.combinedTokenEstimate}`);
  console.log(`documents: ${result.context.documents.length}`);
  for (const doc of result.context.documents) {
    console.log(`  - ${doc.name} [${doc.kind}] tokens=${doc.summary.estimatedTokens} hints=[${doc.summary.detectedTaskHints.join(",") || "none"}]`);
  }
  console.log("=== Routing plan ===");
  for (const line of result.planNotes) console.log(line);
  console.log("=== Baselines ===");
  for (const [kind, pick] of Object.entries(result.baselinePicks)) {
    console.log(`${kind}: ${pick ?? "none"}`);
  }
  console.log("=== Prior availability ===");
  console.log(`priorAvailable: ${result.priorAvailable}`);
  for (const note of result.priorNotes) console.log(`  - ${note}`);
  console.log(`metricsNote: ${result.metricsNote}`);
}

function printResults(results: ReturnType<typeof runEval>[]): void {
  console.log(`analyzed ${results.length} prompts`);
  let i = 0;
  for (const result of results) {
    i++;
    console.log(`\n--- prompt ${i} ---`);
    printResult(result);
  }
}

function loadDocumentsFromDir(dir: string): Document[] {
  const entries = readdirSync(dir, { withFileTypes: true });
  const docs: Document[] = [];
  for (const entry of entries) {
    if (entry.isDirectory()) continue;
    const ext = entry.name.split(".").pop()?.toLowerCase();
    if (!ext || !TEXT_EXTS.has(ext)) continue;
    const filePath = resolve(dir, entry.name);
    try {
      docs.push({
        name: entry.name,
        kind: ext === "md" ? "markdown" : ext === "json" ? "json" : ext === "csv" ? "table" : "plain",
        text: readFileSync(filePath, "utf8"),
        summary: {
          estimatedTokens: 0,
          hasCodeFences: false,
          hasJson: false,
          hasTableLikeStructure: false,
          detectedTaskHints: [],
        },
      });
    } catch (err: unknown) {
      console.error(`could not read ${filePath}: ${err instanceof Error ? err.message : err}`);
    }
  }
  return docs;
}

const TEXT_EXTS = new Set(["md", "markdown", "txt", "json", "csv", "ts", "js", "py", "rs", "go", "yaml", "yml"]);

main();

