import { BENCHMARKS, CATEGORY_WEIGHTS, TIER_PRIOR } from "./affinity";
import type { BuildResult } from "./build";
import { CATEGORIES } from "./types";

/**
 * Report renderer shared by `research:normalize` and `research:report`, so the
 * committed report always matches the artifact that was produced beside it.
 */
export function renderResearchReport(input: {
  result: BuildResult;
  retrievedAt: string;
  sources: { id: string; title: string; url: string; license: string }[];
}): string {
  const { result, retrievedAt } = input;
  const { stats, index } = result;
  const vendorRows = Object.entries(stats.vendors)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 25);
  const evidenceTotal = Object.values(stats.evidence).reduce((sum, value) => sum + value, 0) || 1;
  const measured = CATEGORIES.map((category) => {
    const count = result.records.filter((record) => record.profile.categories[category]?.evidence === "B").length;
    return `| ${category} | ${count} | ${result.records.length} | ${((count / Math.max(1, result.records.length)) * 100).toFixed(1)}% |`;
  }).join("\n");

  return `# Model research report

Generated: ${retrievedAt}
Artifact version: \`${index.version}\`
Retrieved live from public sources; raw payloads are cached under \`catalog/research/raw/\` for offline replay.

## Coverage

| Metric | Value |
| --- | --- |
| Canonical chat-capable models | **${index.counts.models}** |
| Models with a capability profile | ${index.counts.profiled} |
| Models with measured benchmark evidence | ${index.counts.measured} |
| Vendors | ${index.counts.vendors} |
| Provider offerings seen | ${stats.rawRows} |
| Rows without a canonical id (skipped) | ${stats.rowsWithoutCanonicalId} |
| OpenRouter entries matched to an existing model | ${stats.openrouterMatched} / ${stats.openrouterModels} |
| Models added from OpenRouter only | ${stats.openrouterCreated} |
| Aider rows matched | ${stats.aiderMatched} / ${stats.aiderRows} (${stats.aiderAmbiguous} ambiguous) |
| SWE-bench Verified rows matched | ${stats.swebenchMatched} / ${stats.swebenchRows} (${stats.swebenchAmbiguous} ambiguous) |

Counting rule: one canonical model per identity, not per provider replica. A row
only becomes a record when the source states a canonical id; resellers are
offerings, not extra models. Nothing was padded to reach a count.

## Evidence distribution

| Level | Models | Share |
| --- | --- | --- |
${Object.entries(stats.evidence)
  .sort()
  .map(([level, count]) => `| ${level} | ${count} | ${((count / evidenceTotal) * 100).toFixed(1)}% |`)
  .join("\n")}

B = reputable third-party leaderboard. C = explicitly labelled inference (family
inheritance or tier prior). D = unknown. No A-level provider-published eval was
collected in this pass, so no model is claimed as A.

## Per-category measured coverage

| Category | Measured | Total | Coverage |
| --- | --- | --- | --- |
${measured}

Only \`code\`, \`tool-use\` and part of \`general-chat\` have permitted public
benchmarks in this pipeline. Every other category is a C-level prior, and is
labelled as such in the record. This is the honest state, not a gap to paper
over with invented numbers.

## Benchmark sources

${Object.values(BENCHMARKS)
  .map(
    (benchmark) =>
      `- **${benchmark.label}** (${benchmark.metric}, anchors ${benchmark.lo}–${benchmark.hi}) — <${benchmark.url}>. ${benchmark.note}`,
  )
  .join("\n")}

Weights per category (renormalised over the metrics a model actually has):

${CATEGORIES.filter((category) => Object.keys(CATEGORY_WEIGHTS[category]).length > 0)
  .map(
    (category) =>
      `- ${category}: ${Object.entries(CATEGORY_WEIGHTS[category])
        .map(([key, weight]) => `${BENCHMARKS[key as keyof typeof BENCHMARKS].label} ${weight}`)
        .join(", ")}`,
  )
  .join("\n")}

## Vendor coverage (top 25)

${vendorRows.map(([vendor, count]) => `- ${vendor}: ${count}`).join("\n")}

## Tier rule

Parameter count when disclosed (>=200B frontier, >=30B large, >=8B medium,
>=3B small), otherwise cheapest output price per 1M tokens (>= $30 frontier,
>= $8 large, >= $2 medium, >= $0.40 small). Tier priors used for unmeasured
categories: ${Object.entries(TIER_PRIOR)
    .map(([tier, value]) => `${tier} ${value}`)
    .join(", ")}.

## Conflicts and gaps

- **SWE-bench is a system score.** Each row includes an agent/scaffold, so two
  entries for the same model can differ. We keep the highest verified score and
  record the agent in the metric note; this is not a pure model measurement.
- **Name matching is conservative.** Leaderboard names are matched by token
  signature; anything ambiguous is counted and skipped rather than guessed.
- **Provider prices differ.** The record stores the cheapest offering; the
  per-provider table keeps every offer.
- **No live latency/throughput measurement** was collected. Performance fields
  are null rather than estimated, and \`:nitro\` still uses this gateway's own
  observed stats.
- **Deprecated models** remain in the catalog when the upstream still lists
  them, marked \`deprecated\`.

## Sources

${input.sources.map((source) => `- ${source.id} — ${source.title} <${source.url}> (${source.license})`).join("\n")}
`;
}
