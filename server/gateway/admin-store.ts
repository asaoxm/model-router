import type { AccessKey, CreatedKey, KeyPrivacy, Policy, PolicyVersion, RequestLog, RequestPage, Settings, Stats } from "../../src/lib/api/schemas";
import type { Clock } from "../core/clock";
import { newId } from "../core/clock";
import { MemoryAdminData, type AdminData } from "./key-store";

/** Every access key secret starts with this; the API tells keys from admin tokens by it. */
export const ACCESS_KEY_PREFIX = "sk-mr-";

export interface KeyInput {
  name: string;
  note?: string;
  rateLimitPerMin?: number | null;
  monthlyCapUsd?: number | null;
  privacy?: KeyPrivacy;
  defaultRoute?: string | null;
}

/**
 * Admin storage port (settings, access keys, policy versions, request log and
 * hourly stats rollups). The in-memory implementation backs tests and local
 * development; SQLite and D1 implement the same interface.
 */
export interface AdminStore {
  getSettings(): Promise<Settings>;
  saveSettings(patch: Partial<Settings>): Promise<Settings>;

  listKeys(): Promise<AccessKey[]>;
  createKey(input: KeyInput): Promise<CreatedKey>;
  revokeKey(id: string): Promise<boolean>;
  findKeyByHash(hash: string): Promise<AccessKey | null>;
  /** Records use at most once a minute, to keep writes off the hot path. */
  touchKey(key: AccessKey): Promise<void>;
  keySpendSince(keyId: string, sinceMs: number): Promise<number>;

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
export class MemoryAdminStore implements AdminStore {
  private settings: Settings = { ...DEFAULT_SETTINGS };
  private policy: Policy = { ...DEFAULT_POLICY };
  private readonly versions: PolicyVersion[] = [];
  private lastPruneAt = 0;

  constructor(
    private readonly clock: Clock,
    /** Request history and access keys: durable on SQLite and D1 when the runtime passes the bench store (0038, 0041). */
    private readonly requestLog: AdminData = new MemoryAdminData(),
  ) {}

  async getSettings(): Promise<Settings> {
    return { ...this.settings };
  }

  async saveSettings(patch: Partial<Settings>): Promise<Settings> {
    this.settings = { ...this.settings, ...patch, hfTokenSet: Boolean(this.settings.hfTokenSet || patch.hfTokenSet) };
    return { ...this.settings };
  }

  async listKeys(): Promise<AccessKey[]> {
    return this.requestLog.listAccessKeys();
  }

  async createKey(input: KeyInput): Promise<CreatedKey> {
    const secret = `${ACCESS_KEY_PREFIX}${randomHex(24)}`;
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
      privacy: input.privacy ?? "any",
      defaultRoute: input.defaultRoute ?? null,
    };
    await this.requestLog.insertAccessKey(key, hash);
    // The plaintext secret is returned once and never stored.
    return { key: { ...key }, secret };
  }

  async revokeKey(id: string): Promise<boolean> {
    return this.requestLog.revokeAccessKey(id, this.clock.now());
  }

  async findKeyByHash(hash: string): Promise<AccessKey | null> {
    return this.requestLog.findAccessKeyByHash(hash);
  }

  async touchKey(key: AccessKey): Promise<void> {
    const now = this.clock.now();
    if (key.lastUsedAt !== null && now - key.lastUsedAt < 60_000) return;
    await this.requestLog.touchAccessKey(key.id, now);
  }

  async keySpendSince(keyId: string, sinceMs: number): Promise<number> {
    return this.requestLog.keySpendSince(keyId, sinceMs);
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
    return this.requestLog.listRequestLogs(input);
  }

  async getRequest(id: string): Promise<RequestLog | null> {
    return this.requestLog.getRequestLog(id);
  }

  async clearRequests(): Promise<number> {
    return this.requestLog.clearRequestLogs();
  }

  async recordRequest(request: RequestLog): Promise<void> {
    await this.requestLog.saveRequestLog(request);
    // Retention: prune at most once an hour, never on a read path.
    const now = this.clock.now();
    if (this.settings.retentionDays !== null && now - this.lastPruneAt >= 3_600_000) {
      this.lastPruneAt = now;
      await this.requestLog.pruneRequestLogs(now - this.settings.retentionDays * 86_400_000);
    }
  }

  /** Reads SQL rollups (or the in-memory equivalent): a dashboard card never pages the log. */
  async stats(range: "1h" | "24h" | "7d", now: number): Promise<Stats> {
    const spanMs = range === "1h" ? 3_600_000 : range === "24h" ? 86_400_000 : 7 * 86_400_000;
    const bucketMs = range === "1h" ? 5 * 60_000 : 3_600_000;
    const buckets = Math.ceil(spanMs / bucketMs);
    // End on the bucket containing `now`, so a request just recorded is visible.
    const start = Math.floor(now / bucketMs) * bucketMs - (buckets - 1) * bucketMs;
    const rollup = new Map((await this.requestLog.requestRollup(start, bucketMs)).map((bucket) => [bucket.start, bucket]));

    let requests = 0;
    let errors = 0;
    let latencySum = 0;
    let costPico = 0;
    const requestSeries: { t: number; v: number }[] = [];
    const spendSeries: { t: number; v: number }[] = [];
    const latencySeries: { t: number; v: number }[] = [];

    for (let i = 0; i < buckets; i++) {
      const t = start + i * bucketMs;
      const bucket = rollup.get(t);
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
    return this.requestLog.requestSpendSince(sinceMs);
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
