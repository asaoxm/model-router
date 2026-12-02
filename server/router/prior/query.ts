/**
 * Query-side features for the router prior.
 *
 * Two blocks, both deterministic and bounded:
 *
 * 1. **Handcrafted** (12): length, turns, code/math signals, structural flags,
 *    and a one-hot task type.
 * 2. **Hashed n-grams** (12 folded buckets): character 3-grams plus word
 *    unigrams and bigrams, hashed with FNV-1a into 4096 buckets, then folded to
 *    12 dimensions. Folding is a deliberate hashing projection so the weight
 *    vector stays small enough for a Worker; collisions are real and are why
 *    the trainer reports an n-gram ablation instead of assuming a gain.
 *
 * The raw 4096-bucket sketch is also used to cluster prompts for
 * leave-cluster-out validation, so a near-duplicate prompt cannot leak across
 * the split.
 *
 * No prompt text is stored in the artifact or the trace.
 */
import { classify, type TaskType } from "../classify";

export const PRIOR_FEATURE_VERSION = "prior-features-v1";
export const NGRAM_BUCKETS = 4096;
export const NGRAM_FOLD = 12;
export const MAX_GRAMS = 64;

export const QUERY_FEATURE_NAMES = [
  "q_logTokens",
  "q_turns",
  "q_hasCode",
  "q_mathRatio",
  "q_hasTools",
  "q_hasImages",
  "q_hasJsonSchema",
  "q_taskCode",
  "q_taskMath",
  "q_taskReasoning",
  "q_taskKnowledge",
  "q_taskSummarization",
  "q_ngram0",
  "q_ngram1",
  "q_ngram2",
  "q_ngram3",
  "q_ngram4",
  "q_ngram5",
  "q_ngram6",
  "q_ngram7",
  "q_ngram8",
  "q_ngram9",
  "q_ngram10",
  "q_ngram11",
] as const;

export interface QueryInput {
  text: string;
  promptTokens: number;
  turns: number;
  hasTools: boolean;
  hasImages: boolean;
  hasJsonSchema: boolean;
  taskType: TaskType;
}

export interface QueryFeatures {
  vector: number[];
  /** 0..4, a stable sketch of the prompt's n-grams for cluster-out splits. */
  cluster: number;
  promptTokens: number;
  turns: number;
  /** Raw prompt length, so an empty prompt is detectable without the vector. */
  textLength: number;
}

/** Stable 32-bit FNV-1a over a grammar. */
export function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Bounded gram sketch: character 3-grams over the first 4,000 characters, then
 * word unigrams and bigrams over the first 512 words. At most 64 grams.
 */
export function gramBuckets(text: string): number[] {
  const normalized = text.toLowerCase().replace(/\s+/g, " ").trim();
  if (!normalized) return [];
  const buckets: number[] = [];

  for (let index = 0; index + 3 <= normalized.length && buckets.length < MAX_GRAMS; index++) {
    buckets.push(fnv1a(`c:${normalized.slice(index, index + 3)}`) % NGRAM_BUCKETS);
  }

  const words = normalized.slice(0, 4_000).split(" ").filter(Boolean).slice(0, 512);
  for (let index = 0; index < words.length && buckets.length < MAX_GRAMS; index++) {
    buckets.push(fnv1a(`w:${words[index]}`) % NGRAM_BUCKETS);
    if (index + 1 < words.length && buckets.length < MAX_GRAMS) {
      buckets.push(fnv1a(`b:${words[index]} ${words[index + 1]}`) % NGRAM_BUCKETS);
    }
  }

  return buckets;
}

/** Stable prompt sketch used for cluster-out validation. */
export function promptCluster(text: string): number {
  let accumulator = 0;
  const seen = new Set<number>();
  for (const bucket of gramBuckets(text)) {
    if (seen.has(bucket)) continue;
    seen.add(bucket);
    accumulator ^= Math.imul(bucket, 0x9e3779b1) >>> 0;
  }
  return (accumulator >>> 0) % 5;
}

export function extractQuery(input: QueryInput): QueryFeatures {
  const text = input.text;
  const mathSymbols = text.match(/[+\-*/=^%]/g)?.length ?? 0;
  const mathRatio = text.length > 0 ? mathSymbols / text.length : 0;
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;

  const task = input.taskType;
  const handcrafted = [
    Math.min(1, Math.log10(1 + Math.max(0, input.promptTokens)) / 5),
    Math.min(1, Math.max(0, input.turns) / 20),
    /```/.test(text) || /\b(function|const|class|def|import|return|interface)\b/.test(text) ? 1 : 0,
    Math.min(1, mathRatio * 20),
    input.hasTools ? 1 : 0,
    input.hasImages ? 1 : 0,
    input.hasJsonSchema ? 1 : 0,
    task === "code" ? 1 : 0,
    task === "math" ? 1 : 0,
    task === "reasoning" ? 1 : 0,
    task === "knowledge" ? 1 : 0,
    task === "summarization" ? 1 : 0,
  ];

  const buckets = gramBuckets(text);
  const folded = new Array<number>(NGRAM_FOLD).fill(0);
  let maxCount = 1;
  const counts = new Map<number, number>();
  for (const bucket of buckets) counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
  for (const count of counts.values()) maxCount = Math.max(maxCount, count);
  for (const [bucket, count] of [...counts.entries()].sort((a, b) => a[0] - b[0])) {
    folded[bucket % NGRAM_FOLD] = Math.max(folded[bucket % NGRAM_FOLD] ?? 0, count / maxCount);
  }

  const vector = [...handcrafted, ...folded].map((value) => Number(value.toFixed(6)));

  return {
    vector,
    cluster: promptCluster(text),
    promptTokens: input.promptTokens,
    turns: Math.max(0, input.turns),
    textLength: text.length,
  };
}

/** Convenience for the CLI and for a plan request that only has messages. */
export function queryFromText(text: string, overrides: Partial<QueryInput> = {}): QueryFeatures {
  const features = classify({
    messages: [{ role: "user", content: text }],
    ...(overrides.hasTools !== undefined ? { hasTools: overrides.hasTools } : {}),
    ...(overrides.hasJsonSchema !== undefined ? { hasJsonSchema: overrides.hasJsonSchema } : {}),
    ...(overrides.hasImages !== undefined ? { hasImages: overrides.hasImages } : {}),
    ...(overrides.taskType !== undefined ? { overrideTaskType: overrides.taskType } : {}),
  });
  return extractQuery({
    text,
    promptTokens: features.promptTokensEst,
    turns: features.turns,
    hasTools: features.hasTools,
    hasImages: features.hasImages,
    hasJsonSchema: features.hasJsonSchema,
    taskType: features.taskType,
  });
}

/** `[bias, ...query, ...candidate]`, where the candidate vector drops its bias. */
export function combineVectors(query: readonly number[], candidate: readonly number[]): number[] {
  return [1, ...query, ...candidate.slice(1)];
}

export function vectorNorm(vector: readonly number[]): number {
  let sum = 0;
  for (const value of vector) sum += value * value;
  return Math.sqrt(sum);
}
