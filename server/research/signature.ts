/**
 * Conservative name matching between leaderboards ("Claude 4.5 Opus") and
 * catalog ids ("anthropic/claude-opus-4-5").
 *
 * A signature is the sorted set of alphanumeric tokens with version dots split
 * ("4.5" -> "4", "5"), and no marketing words. Two names match only when their
 * signatures are identical; anything else is reported as unmatched rather than
 * guessed.
 */

const DROP_TOKENS = new Set([
  "ai",
  "api",
  "beta",
  "chat",
  "experimental",
  "exp",
  "for",
  "instruct",
  "it",
  "latest",
  "model",
  "models",
  "preview",
  "the",
  "and",
]);

export function signature(name: string): string {
  // Agent names are written as "Agent + Model"; the model is after the plus.
  // Parentheticals are effort notes ("o1 (high)"), and date stamps identify a
  // snapshot of the same model, not a different model.
  const base = name
    .split("+")
    .at(-1)!
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b20\d{2}[-.]\d{2}[-.]\d{2}\b/g, " ")
    .replace(/\b20\d{6}\b/g, " ")
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ");

  const tokens = base
    .toLowerCase()
    .replace(/[._-]+/g, " ")
    .replace(/([a-z])(\d)/g, "$1 $2")
    .replace(/(\d)([a-z])/g, "$1 $2")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .filter((token) => !DROP_TOKENS.has(token))
    // "2.0" and "2" are the same generation; zero padding and years are noise.
    .filter((token) => token !== "0" && !/^0\d$/.test(token) && !/^\d{4}$/.test(token));

  return [...new Set(tokens)].sort().join(" ");
}

export interface CandidateRef {
  id: string;
  vendor: string;
  aliases?: readonly string[];
}

/**
 * Index signature -> candidate ids. Locking is deterministic: the vendor match
 * wins, then the shortest id, then lexicographic order.
 */
export class SignatureIndex {
  private readonly bySignature = new Map<string, CandidateRef[]>();

  constructor(candidates: readonly CandidateRef[]) {
    for (const candidate of candidates) {
      // Index the full id (vendor included) and the slug (vendor omitted):
      // leaderboards use both "Claude 4.5 Opus" and "vLLM + Claude Opus 4.5".
      const names = [
        candidate.id,
        candidate.id.split("/").slice(1).join("/") || candidate.id,
        ...(candidate.aliases ?? []),
      ];
      for (const name of names) {
        const key = signature(name);
        if (!key) continue;
        const bucket = this.bySignature.get(key) ?? [];
        if (!bucket.some((entry) => entry.id === candidate.id)) bucket.push(candidate);
        this.bySignature.set(key, bucket);
      }
    }
  }

  lookup(name: string, vendorHint?: string): { id: string; ambiguous: boolean } | null {
    const bucket = this.bySignature.get(signature(name));
    if (!bucket || bucket.length === 0) return null;
    if (bucket.length === 1) return { id: bucket[0]!.id, ambiguous: false };

    const hint = vendorHint ? canonicalVendor(vendorHint) : null;
    const preferred = hint ? bucket.filter((entry) => canonicalVendor(entry.vendor) === hint) : [];
    const pool = preferred.length > 0 ? preferred : bucket;
    const chosen = [...pool].sort(
      (a, b) => a.id.length - b.id.length || a.id.localeCompare(b.id),
    )[0]!;
    return { id: chosen.id, ambiguous: pool.length > 1 };
  }
}

const VENDOR_ALIASES: Record<string, string> = {
  anthropic: "anthropic",
  openai: "openai",
  google: "google",
  "google deepmind": "google",
  deepmind: "google",
  meta: "meta",
  "meta-llama": "meta",
  "meta llama": "meta",
  mistral: "mistral",
  "mistral ai": "mistral",
  mistralai: "mistral",
  deepseek: "deepseek",
  "deepseek ai": "deepseek",
  qwen: "alibaba",
  alibaba: "alibaba",
  "alibaba cloud": "alibaba",
  xai: "x-ai",
  "x-ai": "x-ai",
  cohere: "cohere",
  microsoft: "microsoft",
  nvidia: "nvidia",
  amazon: "amazon",
  moonshot: "moonshotai",
  moonshotai: "moonshotai",
  zhipu: "zhipuai",
  zhipuai: "zhipuai",
  minimax: "minimax",
  openrouter: "openrouter",
  "ibm": "ibm",
};

export function canonicalVendor(name: string): string {
  const key = name.trim().toLowerCase();
  return VENDOR_ALIASES[key] ?? key.replace(/\s+/g, "-");
}

/** Best-effort vendor for a canonical id that may or may not contain an author. */
export function vendorFromId(id: string, providerId: string): string {
  const author = id.includes("/") ? id.split("/")[0]! : providerId;
  return canonicalVendor(author.replace(/^~/, ""));
}
