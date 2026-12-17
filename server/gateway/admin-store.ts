import type { AccessKey, CreatedKey, Policy, PolicyVersion, RequestLog, RequestPage, Settings, Stats } from "../../src/lib/api/schemas";
import type { Clock } from "../core/clock";
import { newId } from "../core/clock";
import { picoFromUsd } from "../core/money";

/**
 * Admin storage port (settings, access keys, policy versions, request log and
 * hourly stats rollups). The in-memory implementation backs tests and local
 * development; SQLite and D1 implement the same interface.
 */
export interface AdminStore {
  getSettings(): Promise<Settings>;
  saveSettings(patch: Partial<Settings>): Promise<Settings>;

  listKeys(): Promise<AccessKey[]>;
  createKey(input: { name: string; note?: string; rateLimitPerMin?: number | null; monthlyCapUsd?: number | null }): Promise<CreatedKey>;
  revokeKey(id: string): Promise<boolean>;
  findKeyByHash(hash: string): Promise<AccessKey | null>;

  getPolicy(): Promise<Policy>;
  savePolicy(policy: Policy, note?: string): Promise<Policy>;
  listPolicyVersions(): Promise<PolicyVersion[]>;
  restorePolicy(id: string): Promise<Policy>;

  listRequests(input: { cursor: string | null; limit: number; status?: "ok" | "error" }): Promise<RequestPage>;
  getRequest(id: string): Promise<RequestLog | null>;
  clearRequests(): Promise<number>;
  recordRequest(request: RequestLog): Promise<void>;

  stats(range: "1h" | "24h" | "7d", now: number): Promise<Stats>;
  spendSince(sinceMs: number): Promise<number>;
}

export const DEFAULT_SETTINGS: Settings = {
  keepRequestLog: true,
  storePrompts: false,
  retentionDays: 30,
  localAuthEnabled: false,
  probeEnabled: false,
  probeDailyBudgetUsd: 0,
  codeExecEnabled: false,
  hfTokenSet: false,
  monthlyCapUsd: null,
};

export const DEFAULT_POLICY: Policy = {
  preset: "balanced",
  fallbacks: [],
  rules: [],
  advancedYaml: null,
  updatedAt: 0,
};

interface HourBucket {
  requests: number;
  errors: number;
  latencySum: number;
  costPico: number;
}

export class MemoryAdminStore implements AdminStore {
  private settings: Settings = { ...DEFAULT_SETTINGS };
  private readonly keys: AccessKey[] = [];
  private readonly hashes = new Map<string, string>();
  private policy: Policy = { ...DEFAULT_POLICY };
  private readonly versions: PolicyVersion[] = [];
  private readonly requests: RequestLog[] = [];
  private readonly buckets = new Map<number, HourBucket>();

  constructor(private readonly clock: Clock) {}

  async getSettings(): Promise<Settings> {
    return { ...this.settings };
  }

  async saveSettings(patch: Partial<Settings>): Promise<Settings> {
    this.settings = { ...this.settings, ...patch, hfTokenSet: Boolean(this.settings.hfTokenSet || patch.hfTokenSet) };
    return { ...this.settings };
  }

  async listKeys(): Promise<AccessKey[]> {
    return this.keys.filter((key) => !key.revokedAt).map((key) => ({ ...key }));
  }

  async createKey(input: { name: string; note?: string; rateLimitPerMin?: number | null; monthlyCapUsd?: number | null }): Promise<CreatedKey> {
    const secret = `sk-mr-${randomHex(24)}`;
    const hash = await sha256Hex(secret);
    const key: AccessKey = {
      id: newId("key"),
      name: input.name,
      note: input.note ?? null,
      prefix: secret.slice(0, 12),
      createdAt: this.clock.now(),
      lastUsedAt: null,
      rateLimitPerMin: input.rateLimitPerMin ?? null,
      monthlyCapUsd: input.monthlyCapUsd ?? null,
      revokedAt: null,
    };
    this.keys.push(key);
    this.hashes.set(hash, key.id);
    // The plaintext secret is returned once and never stored.
    return { key: { ...key }, secret };
  }

  async revokeKey(id: string): Promise<boolean> {
    const key = this.keys.find((entry) => entry.id === id);
    if (!key || key.revokedAt) return false;
    key.revokedAt = this.clock.now();
    return true;
  }

  async findKeyByHash(hash: string): Promise<AccessKey | null> {
    const id = this.hashes.get(hash);
    const key = this.keys.find((entry) => entry.id === id);
    return key && !key.revokedAt ? { ...key } : null;
  }

  async getPolicy(): Promise<Policy> {
    return structuredClone(this.policy);
  }

  async savePolicy(policy: Policy, note = ""): Promise<Policy> {
    const next: Policy = { ...structuredClone(policy), updatedAt: this.clock.now() };
    this.policy = next;
    this.versions.push({ id: newId("pol"), createdAt: next.updatedAt, policy: structuredClone(next), note });
    return structuredClone(next);
  }

  async listPolicyVersions(): Promise<PolicyVersion[]> {
    // Newest first; insertion order breaks ties when two saves share a timestamp.
    return [...this.versions].reverse().map((version) => structuredClone(version));
  }

  async restorePolicy(id: string): Promise<Policy> {
    const version = this.versions.find((entry) => entry.id === id);
    if (!version) throw new Error("Policy version not found.");
    return this.savePolicy(version.policy, `Restored ${version.id}`);
  }

  async listRequests(input: { cursor: string | null; limit: number; status?: "ok" | "error" }): Promise<RequestPage> {
    const filtered = this.requests.filter((request) => (input.status ? request.status === input.status : true));
    const start = input.cursor ? filtered.findIndex((request) => request.id === input.cursor) + 1 : 0;
    const items = filtered.slice(start, start + input.limit);
    return {
      items: structuredClone(items),
      total: filtered.length,
      nextCursor: start + input.limit < filtered.length ? (items.at(-1)?.id ?? null) : null,
    };
  }

  async getRequest(id: string): Promise<RequestLog | null> {
    const request = this.requests.find((entry) => entry.id === id);
    return request ? structuredClone(request) : null;
  }

  async clearRequests(): Promise<number> {
    const count = this.requests.length;
    this.requests.length = 0;
    this.buckets.clear();
    return count;
  }

  async recordRequest(request: RequestLog): Promise<void> {
    this.requests.push(structuredClone(request));
    const bucketStart = Math.floor(request.at / 3_600_000) * 3_600_000;
    const bucket = this.buckets.get(bucketStart) ?? { requests: 0, errors: 0, latencySum: 0, costPico: 0 };
    bucket.requests++;
    if (request.status === "error") bucket.errors++;
    bucket.latencySum += request.latencyMs;
    bucket.costPico += picoFromUsd(request.costUsd);
    this.buckets.set(bucketStart, bucket);
  }

  /** Reads only the pre-bucketed rollups: a dashboard card never scans the log. */
  async stats(range: "1h" | "24h" | "7d", now: number): Promise<Stats> {
    const spanMs = range === "1h" ? 3_600_000 : range === "24h" ? 86_400_000 : 7 * 86_400_000;
    const bucketMs = range === "1h" ? 5 * 60_000 : 3_600_000;
    const buckets = Math.ceil(spanMs / bucketMs);
    // End on the bucket containing `now`, so a request just recorded is visible.
    const start = Math.floor(now / bucketMs) * bucketMs - (buckets - 1) * bucketMs;

    let requests = 0;
    let errors = 0;
    let latencySum = 0;
    let costPico = 0;
    const requestSeries: { t: number; v: number }[] = [];
    const spendSeries: { t: number; v: number }[] = [];
    const latencySeries: { t: number; v: number }[] = [];

    for (let i = 0; i < buckets; i++) {
      const t = start + i * bucketMs;
      const bucket = this.buckets.get(t);
      requestSeries.push({ t, v: bucket?.requests ?? 0 });
      spendSeries.push({ t, v: (bucket?.costPico ?? 0) / 1_000_000_000_000 });
      latencySeries.push({ t, v: bucket && bucket.requests > 0 ? bucket.latencySum / bucket.requests : 0 });
      requests += bucket?.requests ?? 0;
      errors += bucket?.errors ?? 0;
      latencySum += bucket?.latencySum ?? 0;
      costPico += bucket?.costPico ?? 0;
    }

    return {
      range,
      requests,
      spendUsd: costPico / 1_000_000_000_000,
      avgLatencyMs: requests > 0 ? latencySum / requests : 0,
      errorRate: requests > 0 ? errors / requests : 0,
      requestSeries,
      spendSeries,
      latencySeries,
    };
  }

  async spendSince(sinceMs: number): Promise<number> {
    let total = 0;
    for (const [bucketStart, bucket] of this.buckets) {
      if (bucketStart >= sinceMs) total += bucket.costPico;
    }
    return total;
  }
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function randomHex(bytes: number): string {
  const buffer = crypto.getRandomValues(new Uint8Array(bytes));
  return [...buffer].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export { sha256Hex };
