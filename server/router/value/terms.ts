/**
 * Portable text features: hashed words and word pairs plus a few shape measures. Needs no
 * encoder, so the gateway can compute the same numbers on Node and on Workers.
 */
export const TERM_BUCKETS = 4096;
const MAX_CHARS = 8_000;

function hash(term: string): number {
  let h = 2166136261;
  for (let i = 0; i < term.length; i++) h = Math.imul(h ^ term.charCodeAt(i), 16777619);
  return (h >>> 0) % TERM_BUCKETS;
}

/** Sparse unit-length vector. Shape measures take the buckets after the hashed ones. */
export function promptTerms(text: string): Map<number, number> {
  const sample = text.slice(0, MAX_CHARS);
  const words = sample.toLowerCase().match(/\\[a-z]+|[\p{L}]+|\d+|[=<>^{}[\]+*/%$]/gu)?.map((word) => /^\d/.test(word) ? "#" : word) ?? [];
  const counts = new Map<number, number>();
  const add = (term: string) => { const key = hash(term); counts.set(key, (counts.get(key) ?? 0) + 1); };
  words.forEach((word, at) => { add(word); if (at > 0) add(`${words[at - 1]} ${word}`); });
  const vector = new Map([...counts].map(([key, count]) => [key, 1 + Math.log(count)] as const));
  const norm = Math.sqrt([...vector.values()].reduce((sum, value) => sum + value * value, 0)) || 1;
  for (const [key, value] of vector) vector.set(key, value / norm);
  const share = (pattern: RegExp) => (sample.match(pattern)?.length ?? 0) / Math.max(1, words.length);
  const shape = [Math.log1p(words.length) / 6, 2 * share(/\\[a-z]+/gi), 2 * share(/\d+/g), 2 * share(/[=<>^{}[\]+*/%]/g)];
  shape.forEach((value, at) => { if (value > 0) vector.set(TERM_BUCKETS + at, Math.min(1.5, value)); });
  return vector;
}

export function termProduct(a: ReadonlyMap<number, number>, b: ReadonlyMap<number, number>): number {
  const [small, large] = a.size < b.size ? [a, b] : [b, a];
  let sum = 0;
  for (const [key, value] of small) sum += value * (large.get(key) ?? 0);
  return sum;
}
