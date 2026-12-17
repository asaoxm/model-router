import { profileIndexSchema } from "./schema";
import type { Category, ProfileEntry, ProfileIndexData } from "./types";

/**
 * Read-only research index used by the router. It is built once at startup from
 * the compact artifact, so ordering never parses a multi-megabyte JSONL file.
 *
 * Missing data is explicit: `get` returns null and the caller falls back to the
 * deterministic rules-based ordering.
 */
export class ProfileIndex {
  private readonly models: ReadonlyMap<string, ProfileEntry>;
  readonly version: string;
  readonly generatedAt: string;
  readonly counts: ProfileIndexData["counts"];

  private constructor(data: ProfileIndexData) {
    const map = new Map<string, ProfileEntry>();
    for (const [id, entry] of Object.entries(data.models)) map.set(id, entry);
    this.models = map;
    this.version = data.version;
    this.generatedAt = data.generatedAt;
    this.counts = data.counts;
  }

  static fromData(data: ProfileIndexData): ProfileIndex {
    return new ProfileIndex(data);
  }

  static parse(text: string): ProfileIndex {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new Error("Research index is not valid JSON. Run `npm run research:normalize`.");
    }
    const parsed = profileIndexSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new Error(`Research index is invalid at ${issue?.path.join(".") || "root"}: ${issue?.message ?? "unknown"}`);
    }
    return new ProfileIndex(parsed.data);
  }

  size(): number {
    return this.models.size;
  }

  get(id: string): ProfileEntry | null {
    return this.models.get(id) ?? null;
  }

  affinity(id: string, category: Category): number | null {
    const entry = this.models.get(id);
    if (!entry) return null;
    return entry.categories[category]?.[0] ?? null;
  }

  evidence(id: string, category: Category): 0 | 1 | 2 | 3 | null {
    const entry = this.models.get(id);
    if (!entry) return null;
    return entry.categories[category]?.[1] ?? null;
  }

  list(): ProfileEntry[] {
    return [...this.models.values()];
  }
}
