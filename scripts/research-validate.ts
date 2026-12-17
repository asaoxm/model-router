/**
 * Validate the research artifacts and re-verify a seeded sample against the raw
 * cache. Exits non-zero on hard failures (schema, duplicates, impossible
 * prices). Soft findings (stale facts, low coverage) are reported, not hidden.
 *
 *   npm run research:validate
 *   npm run research:validate -- --sample 30
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { researchModelSchema, profileIndexSchema, sourceRecordSchema } from "../server/research/schema";
import { parseAider, type SwebenchSplit } from "../server/research/build";
import { SignatureIndex } from "../server/research/signature";
import { BENCHMARKS, type BenchmarkKey } from "../server/research/affinity";
import { hashString } from "../server/core/rng";
import type { Category, ResearchModel } from "../server/research/types";

const ROOT = resolve(process.cwd(), "catalog/research");
const STALE_DAYS = 90;

interface Finding {
  hard: boolean;
  message: string;
}

function parseSample(argv: string[]): number {
  const index = argv.indexOf("--sample");
  if (index === -1) return 30;
  const value = Number(argv[index + 1]);
  return Number.isInteger(value) && value > 0 ? Math.min(500, value) : 30;
}

async function readJsonl(file: string): Promise<unknown[]> {
  const text = await readFile(resolve(ROOT, file), "utf8");
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as unknown);
}

async function main(): Promise<void> {
  const sampleSize = parseSample(process.argv.slice(2));
  const findings: Finding[] = [];

  const rawRecords = await readJsonl("models.jsonl");
  const records = rawRecords.map((raw, index) => {
    const parsed = researchModelSchema.safeParse(raw);
    if (!parsed.success) {
      findings.push({ hard: true, message: `line ${index + 1}: ${parsed.error.issues[0]?.message ?? "invalid record"}` });
      return null;
    }
    return parsed.data;
  }).filter((record): record is NonNullable<typeof record> => record !== null);

  if (records.length !== rawRecords.length) {
    findings.push({ hard: true, message: `${rawRecords.length - records.length} record(s) failed schema validation` });
  }

  // Duplicate detection: canonical ids, and the same (vendor, family, name) fingerprint.
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  for (const record of records) {
    if (seenIds.has(record.id)) findings.push({ hard: true, message: `duplicate canonical id ${record.id}` });
    seenIds.add(record.id);
    const fingerprint = `${record.vendor}|${record.family ?? ""}|${record.name.toLowerCase()}`;
    if (seenNames.has(fingerprint)) findings.push({ hard: false, message: `possible duplicate identity: ${fingerprint}` });
    seenNames.add(fingerprint);
  }

  // Price and profile sanity on integer-scale comparisons.
  for (const record of records) {
    const input = record.pricing.inputPerMTok ? Number(record.pricing.inputPerMTok.value) : null;
    const output = record.pricing.outputPerMTok ? Number(record.pricing.outputPerMTok.value) : null;
    const cached = record.pricing.cachedReadPerMTok ? Number(record.pricing.cachedReadPerMTok.value) : null;
    if ((input !== null && input < 0) || (output !== null && output < 0)) {
      findings.push({ hard: true, message: `${record.id}: negative price` });
    }
    for (const offering of record.offerings) {
      if ((offering.inputPerMTok !== null && offering.inputPerMTok < 0) ||
          (offering.outputPerMTok !== null && offering.outputPerMTok < 0)) {
        findings.push({ hard: true, message: `${record.id}: negative offering price from ${offering.providerId}` });
      }
    }
    // A free input makes a non-zero cached price meaningless rather than wrong;
    // only compare when the provider actually charges for input.
    if (cached !== null && input !== null && input > 0 && cached > input + 1e-9) {
      findings.push({ hard: true, message: `${record.id}: cached read ${cached} exceeds input ${input}` });
    }
    for (const [category, profile] of Object.entries(record.profile.categories) as [Category, typeof record.profile.categories[Category]][]) {
      if (profile.evidence === "B" && profile.metrics.length === 0) {
        findings.push({ hard: true, message: `${record.id}/${category}: B evidence without a metric` });
      }
      if (profile.evidence === "D" && profile.affinity !== null) {
        findings.push({ hard: true, message: `${record.id}/${category}: D evidence with a number` });
      }
      if (profile.affinity !== null && (profile.affinity < 0 || profile.affinity > 1)) {
        findings.push({ hard: true, message: `${record.id}/${category}: affinity out of range` });
      }
    }
  }

  // Freshness: any fact older than 90 days relative to the newest retrieval.
  const newest = records
    .map((record) => record.provenance.updatedAt)
    .sort()
    .at(-1);
  if (newest) {
    const newestTime = Date.parse(newest);
    for (const record of records) {
      const age = (newestTime - Date.parse(record.provenance.updatedAt)) / 86_400_000;
      if (age > STALE_DAYS) {
        findings.push({ hard: false, message: `${record.id}: facts are ${Math.round(age)} days older than the newest source` });
      }
    }
  }

  // Runtime index must validate and agree on model count.
  const indexRaw = JSON.parse(await readFile(resolve(ROOT, "index.json"), "utf8")) as unknown;
  const index = profileIndexSchema.safeParse(indexRaw);
  if (!index.success) {
    findings.push({ hard: true, message: `index.json is invalid: ${index.error.issues[0]?.message ?? "unknown"}` });
  } else if (Object.keys(index.data.models).length !== records.length) {
    findings.push({
      hard: true,
      message: `index has ${Object.keys(index.data.models).length} models but models.jsonl has ${records.length}`,
    });
  }

  const sources = (await readJsonl("sources.jsonl")).map((raw) => sourceRecordSchema.safeParse(raw));
  for (const source of sources) {
    if (!source.success) findings.push({ hard: true, message: `sources.jsonl: ${source.error.issues[0]?.message ?? "invalid"}` });
  }

  // Coverage matrix per vendor.
  const coverage = new Map<string, { models: number; measured: number }>();
  for (const record of records) {
    const bucket = coverage.get(record.vendor) ?? { models: 0, measured: 0 };
    bucket.models++;
    if (Object.values(record.profile.categories).some((profile) => profile.evidence === "B")) bucket.measured++;
    coverage.set(record.vendor, bucket);
  }
  const uncovered = [...coverage.entries()].filter(([, value]) => value.measured === 0).length;

  // Re-verify a deterministic sample against the raw cache.
  const verify = await reVerify(records as ResearchModel[], sampleSize);

  const hard = findings.filter((finding) => finding.hard);
  const soft = findings.filter((finding) => !finding.hard);

  console.log(`[validate] models: ${records.length}`);
  console.log(`[validate] vendors: ${coverage.size} (${uncovered} with no measured model)`);
  console.log(`[validate] hard findings: ${hard.length}`);
  console.log(`[validate] soft findings: ${soft.length}`);
  console.log(`[validate] re-verified sample: ${verify.checked} models, ${verify.mismatches} mismatch(es) (${(verify.rate * 100).toFixed(1)}%)`);
  for (const finding of [...hard, ...soft].slice(0, 25)) {
    console.log(`  ${finding.hard ? "FAIL" : "warn"} ${finding.message}`);
  }
  if (hard.length > 0) process.exit(1);
}

async function reVerify(
  records: ResearchModel[],
  sampleSize: number,
): Promise<{ checked: number; mismatches: number; rate: number }> {
  const raw = await readFile(resolve(ROOT, "raw/modelsdev.json"), "utf8").catch(() => null);
  if (!raw) return { checked: 0, mismatches: 0, rate: 0 };

  const candidates = records.filter((record) =>
    Object.values(record.profile.categories).some((profile) => profile.evidence === "B"),
  );
  candidates.sort((a, b) => hashString(a.id).localeCompare(hashString(b.id)));
  const sample = candidates.slice(0, sampleSize);

  const signatureIndex = new SignatureIndex(records.map((record) => ({ id: record.id, vendor: record.vendor })));
  const aiderRows = parseAider(await readFile(resolve(ROOT, "raw/aider.yml"), "utf8").catch(() => ""));
  const swebenchRaw = JSON.parse(
    await readFile(resolve(ROOT, "raw/swebench.json"), "utf8").catch(() => "{}"),
  ) as Record<string, SwebenchSplit>;
  const verified = Object.values(swebenchRaw).find((split) => (split.name ?? "").toLowerCase() === "verified");

  const observed = new Map<string, Partial<Record<BenchmarkKey, number>>>();
  for (const row of aiderRows) {
    if (!row.model || typeof row.pass_rate_2 !== "number") continue;
    const match = signatureIndex.lookup(row.model);
    if (!match) continue;
    const bucket = observed.get(match.id) ?? {};
    bucket.aider_polyglot = Math.max(bucket.aider_polyglot ?? 0, row.pass_rate_2);
    observed.set(match.id, bucket);
  }
  for (const entry of verified?.results ?? []) {
    const name = entry.model_display ?? "";
    if (!name || typeof entry.resolved !== "number") continue;
    const match = signatureIndex.lookup(name);
    if (!match) continue;
    const bucket = observed.get(match.id) ?? {};
    bucket.swebench_verified = Math.max(bucket.swebench_verified ?? 0, entry.resolved);
    observed.set(match.id, bucket);
  }

  let checked = 0;
  let mismatches = 0;
  for (const record of sample) {
    const metrics = Object.values(record.profile.categories).flatMap((profile) => profile.metrics);
    for (const metric of metrics) {
      const key = (Object.keys(BENCHMARKS) as BenchmarkKey[]).find(
        (candidate) => BENCHMARKS[candidate].label === metric.benchmark,
      );
      if (!key) continue;
      const seen = observed.get(record.id)?.[key];
      if (seen === undefined) continue;
      checked++;
      if (Math.abs(seen - metric.value) > 0.01) mismatches++;
    }
  }
  const rate = checked === 0 ? 0 : mismatches / checked;
  return { checked, mismatches, rate };
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
