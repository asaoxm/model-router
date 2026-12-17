import { createHash } from "node:crypto";

export type DatasetUse = "training" | "external-evaluation" | "regression";
export type PromptInput = { dataset: string; sourceId: string; text: string; use: DatasetUse };
export type OutcomeInput = {
  dataset: string;
  sourceId: string;
  modelId: string;
  family: string;
  labelClass: "objective" | "judge-score" | "weak-affinity";
  protocol: string;
  score: number;
};

export function sha256(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Conservative screen for public samples. Review surviving text before approving a new corpus. */
export function scrubPrompt(input: string): { text: string; changed: boolean } {
  const text = input
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED_KEY]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[REDACTED_EMAIL]")
    .replace(/\b(?:https?:\/\/[^\s/@]+:[^\s/@]+@)[^\s<>"']+/gi, "[REDACTED_URL]")
    .replace(/\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{16,}|(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{20,}|hf_[A-Za-z0-9]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16})\b/g, "[REDACTED_TOKEN]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, "Bearer [REDACTED_TOKEN]")
    .replace(/(?<!\w)(?:\+\d{1,3}[ .-])?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}(?!\w)/g, "[REDACTED_PHONE]");
  return { text, changed: text !== input };
}

function normalizePrompt(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

function shingles(text: string): ReadonlySet<string> {
  const chars = [...text];
  const fragments = new Set<string>();
  for (let i = 0; i + 5 <= chars.length; i++) fragments.add(chars.slice(i, i + 5).join(""));
  return fragments;
}

function signatures(parts: ReadonlySet<string>): number[] {
  const minima = Array<number>(24).fill(0xffffffff);
  for (const part of parts) {
    const digest = createHash("sha256").update(part).digest();
    const first = digest.readUInt32LE(0);
    const delta = digest.readUInt32LE(4) | 1;
    for (let offset = 0; offset < minima.length; offset++) {
      minima[offset] = Math.min(minima[offset]!, (first + Math.imul(delta, offset)) >>> 0);
    }
  }
  return minima;
}

function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let shared = 0;
  for (const key of a) if (b.has(key)) shared++;
  return shared / (a.size + b.size - shared);
}

function stableFold(salt: string, value: string, count: number): number {
  return Number.parseInt(sha256(`${salt}:v1:${value}`).slice(0, 8), 16) % count;
}

/** Assign every connected near-duplicate group a stable cluster id before splitting. */
function clusterPrompts(prompts: Array<{ hash: string; normalized: string }>): Map<string, string> {
  const ancestors = prompts.map((_, i) => i);
  const find = (n: number): number => {
    while (ancestors[n] !== n) {
      ancestors[n] = ancestors[ancestors[n]!]!;
      n = ancestors[n]!;
    }
    return n;
  };
  const buckets = new Map<string, number[]>();
  const normalizedRoots = new Map<string, number>();
  const sets = prompts.map((row) => shingles(row.normalized));
  for (let i = 0; i < prompts.length; i++) {
    const normalized = prompts[i]!.normalized;
    const earlier = normalizedRoots.get(normalized);
    if (earlier === undefined) normalizedRoots.set(normalized, i);
    else ancestors[i] = find(earlier);
    const parts = sets[i]!;
    if (parts.size < 5) continue;
    const signature = signatures(parts);
    const examined = new Set<number>();
    for (let band = 0; band < 8; band++) {
      const key = [band, ...signature.slice(band * 3, band * 3 + 3)].join(":");
      const neighbours = buckets.get(key) ?? [];
      for (const neighbour of neighbours) {
        if (examined.has(neighbour)) continue;
        examined.add(neighbour);
        if (jaccard(parts, sets[neighbour]!) < 0.85) continue;
        const left = find(i);
        const right = find(neighbour);
        ancestors[Math.max(left, right)] = Math.min(left, right);
      }
      neighbours.push(i);
      buckets.set(key, neighbours);
    }
  }
  return new Map(prompts.map((row, i) => [row.hash, prompts[find(i)]!.hash]));
}

type Reference = Pick<PromptInput, "dataset" | "sourceId" | "use">;

function referenceKey(row: Pick<PromptInput, "dataset" | "sourceId">): string {
  return JSON.stringify([row.dataset, row.sourceId]);
}

export function curateDataset(prompts: readonly PromptInput[], outcomeInputs: readonly OutcomeInput[]) {
  const byHash = new Map<string, { normalized: string; text: string; references: Reference[] }>();
  const referenceHashes = new Map<string, string>();
  let quarantinedPrompts = 0;
  for (const row of [...prompts].sort((a, b) => referenceKey(a).localeCompare(referenceKey(b)))) {
    const scrubbed = scrubPrompt(row.text);
    // Discard the score for materially changed prompts along with the original text.
    if (scrubbed.changed || !scrubbed.text.trim()) {
      quarantinedPrompts++;
      continue;
    }
    const normalized = normalizePrompt(scrubbed.text);
    // Exact prompt IDs preserve case and indentation. Similar forms still
    // share a split cluster, without borrowing each other's outcome scores.
    const hash = sha256(scrubbed.text.normalize("NFC").replace(/\r\n/g, "\n"));
    const key = referenceKey(row);
    if (referenceHashes.has(key)) throw new Error("Duplicate prompt source key.");
    referenceHashes.set(key, hash);
    const prior = byHash.get(hash);
    const reference = { dataset: row.dataset, sourceId: row.sourceId, use: row.use };
    if (prior) prior.references.push(reference);
    else byHash.set(hash, { normalized, text: scrubbed.text, references: [reference] });
  }

  const distinct = [...byHash].sort(([a], [b]) => a.localeCompare(b)).map(([hash, row]) => ({ hash, ...row }));
  const clusters = clusterPrompts(distinct);
  const uses = new Map<string, Set<DatasetUse>>();
  for (const row of distinct) {
    const cluster = clusters.get(row.hash)!;
    const group = uses.get(cluster) ?? new Set<DatasetUse>();
    for (const reference of row.references) group.add(reference.use);
    uses.set(cluster, group);
  }
  const records = distinct.map(({ hash, text, references }) => {
    const cluster = clusters.get(hash)!;
    const group = uses.get(cluster)!;
    const fold = stableFold("prompt", cluster, 100);
    const split = group.has("external-evaluation") ? "external-test"
      : group.has("regression") ? "regression"
        : fold < 70 ? "train" : fold < 80 ? "development" : fold < 90 ? "calibration" : "final-test";
    return { promptHash: hash, cluster, split, text, references };
  });

  const testByModel = new Map<string, { family: string; fold: number }>();
  const byCell = new Map<string, { promptHash: string; dataset: string; modelId: string; labelClass: OutcomeInput["labelClass"]; protocol: string; score: number } | null>();
  let excludedOutcomes = 0;
  for (const { dataset, sourceId, modelId, family, score, protocol, labelClass } of outcomeInputs) {
    const promptHash = referenceHashes.get(referenceKey({ dataset, sourceId }));
    if (!promptHash || !Number.isFinite(score) || score < 0 || score > 1) {
      excludedOutcomes++;
      continue;
    }
    const membership = testByModel.get(modelId);
    if (membership && membership.family !== family) throw new Error("Canonical model has inconsistent family mapping.");
    testByModel.set(modelId, { family, fold: stableFold("family", family, 5) });
    const key = JSON.stringify([promptHash, dataset, modelId, protocol, labelClass]);
    const previous = byCell.get(key);
    if (previous === null || (previous && previous.score !== score)) {
      // Conflicting duplicate scores are quarantined; errors never turn into zeros.
      byCell.set(key, null);
      excludedOutcomes += previous ? 2 : 1;
      continue;
    }
    if (previous) {
      excludedOutcomes++;
      continue;
    }
    byCell.set(key, { promptHash, dataset, modelId, labelClass, protocol, score });
  }

  const outcomes = [...byCell].sort(([a], [b]) => a.localeCompare(b)).flatMap(([, cell]) => cell ? [cell] : []);
  const usedModels = new Set(outcomes.map((row) => row.modelId));
  return {
    prompts: records,
    outcomes,
    families: Object.fromEntries([...testByModel].sort(([a], [b]) => a.localeCompare(b)).filter(([id]) => usedModels.has(id))),
    stats: { quarantinedPrompts, duplicatePrompts: prompts.length - quarantinedPrompts - records.length, excludedOutcomes },
  };
}
