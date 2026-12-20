/**
 * Durable request history (decision 0038). The bench SQL store keeps it, so
 * it survives restarts on SQLite and D1. Entries never hold prompt text
 * unless prompt logging is on (see request-content.ts).
 */
import type { RequestLog, RequestPage } from "../../src/lib/api/schemas";
import { picoFromUsd } from "../core/money";

export interface RequestBucket {
  start: number;
  requests: number;
  errors: number;
  latencySum: number;
  costPico: number;
}

/** The fields health and the routing simulator read, without the full entry. */
export interface RequestSample {
  id: string;
  at: number;
  status: "ok" | "error";
  providerId: string;
  requestedModel: string;
  servedModel: string;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  costPico: number;
  features: RequestLog["features"] | null;
}

export interface RequestLogStore {
  saveRequestLog(log: RequestLog): Promise<void>;
  /** Newest first. The cursor is opaque: pass back `nextCursor`. */
  listRequestLogs(input: { cursor: string | null; limit: number; status?: "ok" | "error" }): Promise<RequestPage>;
  getRequestLog(id: string): Promise<RequestLog | null>;
  clearRequestLogs(): Promise<number>;
  /** Deletes entries older than `before`; returns how many. */
  pruneRequestLogs(before: number): Promise<number>;
  /** Totals per bucket of `bucketMs`, for buckets starting at or after `since`. */
  requestRollup(since: number, bucketMs: number): Promise<RequestBucket[]>;
  requestSpendSince(since: number): Promise<number>;
  /** Logged spend of one access key since `since`, in pico-USD. */
  keySpendSince(keyId: string, since: number): Promise<number>;
  /** Newest first, at most `limit`. */
  listRequestSamples(since: number, limit: number): Promise<RequestSample[]>;
}

export const sampleFromLog = (log: RequestLog, costPico: number): RequestSample => ({
  id: log.id,
  at: log.at,
  status: log.status,
  providerId: log.providerId,
  requestedModel: log.requestedModel,
  servedModel: log.servedModel,
  latencyMs: log.latencyMs,
  promptTokens: log.promptTokens,
  completionTokens: log.completionTokens,
  costPico,
  features: log.features ?? null,
});

/** In-memory request log for tests and stores without SQL. Same ordering as the SQL store. */
export class MemoryRequestLog implements RequestLogStore {
  private logs: RequestLog[] = [];

  /** Newest first, like the SQL store. */
  private sortedLogs(): RequestLog[] {
    return [...this.logs].sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
  }

  async saveRequestLog(log: RequestLog): Promise<void> {
    if (!this.logs.some((entry) => entry.id === log.id)) this.logs.push(structuredClone(log));
  }

  async listRequestLogs(input: { cursor: string | null; limit: number; status?: "ok" | "error" }): Promise<RequestPage> {
    const filtered = this.sortedLogs().filter((log) => !input.status || log.status === input.status);
    const match = input.cursor ? /^(\d+)_(.+)$/.exec(input.cursor) : null;
    const after = match ? filtered.filter((log) => log.at < Number(match[1]) || (log.at === Number(match[1]) && log.id < match[2]!)) : filtered;
    const page = after.slice(0, input.limit);
    const last = page.at(-1);
    return { items: structuredClone(page), total: filtered.length, nextCursor: after.length > input.limit && last ? `${last.at}_${last.id}` : null };
  }

  async getRequestLog(id: string): Promise<RequestLog | null> {
    const log = this.logs.find((entry) => entry.id === id);
    return log ? structuredClone(log) : null;
  }

  async clearRequestLogs(): Promise<number> {
    const count = this.logs.length;
    this.logs = [];
    return count;
  }

  async pruneRequestLogs(before: number): Promise<number> {
    const count = this.logs.length;
    this.logs = this.logs.filter((log) => log.at >= before);
    return count - this.logs.length;
  }

  async requestRollup(since: number, bucketMs: number): Promise<RequestBucket[]> {
    const buckets = new Map<number, RequestBucket>();
    for (const log of this.logs) {
      if (log.at < since) continue;
      const start = Math.floor(log.at / bucketMs) * bucketMs;
      const bucket = buckets.get(start) ?? { start, requests: 0, errors: 0, latencySum: 0, costPico: 0 };
      bucket.requests++;
      if (log.status === "error") bucket.errors++;
      bucket.latencySum += Math.round(log.latencyMs);
      bucket.costPico += picoFromUsd(log.costUsd);
      buckets.set(start, bucket);
    }
    return [...buckets.values()].sort((a, b) => a.start - b.start);
  }

  async keySpendSince(keyId: string, since: number): Promise<number> {
    return this.logs.filter((log) => log.keyId === keyId && log.at >= since).reduce((sum, log) => sum + picoFromUsd(log.costUsd), 0);
  }

  async requestSpendSince(since: number): Promise<number> {
    return this.logs.filter((log) => log.at >= since).reduce((sum, log) => sum + picoFromUsd(log.costUsd), 0);
  }

  async listRequestSamples(since: number, limit: number): Promise<RequestSample[]> {
    return this.sortedLogs().filter((log) => log.at >= since).slice(0, limit).map((log) => sampleFromLog(log, picoFromUsd(log.costUsd)));
  }
}

export type HealthLabel = "healthy" | "degraded" | "failing" | "quiet";

export interface ProviderHealth {
  providerId: string;
  requests: number;
  errors: number;
  successRate: number | null;
  medianLatencyMs: number | null;
  lastErrorAt: number | null;
  label: HealthLabel;
  /** Template text for the label. */
  summary: string;
}

/** Fewer requests than this in the window say nothing about a provider. */
export const MIN_HEALTH_REQUESTS = 5;

/**
 * Health per provider from recent requests. Failing: under half succeeded.
 * Degraded: under 90% succeeded. Quiet: too few requests to tell.
 */
export function providerHealth(samples: readonly RequestSample[]): ProviderHealth[] {
  const groups = new Map<string, RequestSample[]>();
  for (const sample of samples) {
    if (!sample.providerId) continue;
    const group = groups.get(sample.providerId) ?? [];
    group.push(sample);
    groups.set(sample.providerId, group);
  }
  return [...groups].map(([providerId, rows]) => {
    const errors = rows.filter((row) => row.status === "error").length;
    const ok = rows.filter((row) => row.status === "ok").map((row) => row.latencyMs).sort((a, b) => a - b);
    const medianLatencyMs = ok.length ? ok[Math.floor((ok.length - 1) / 2)]! : null;
    const successRate = rows.length ? (rows.length - errors) / rows.length : null;
    const lastErrorAt = rows.filter((row) => row.status === "error").reduce<number | null>((latest, row) => (latest === null || row.at > latest ? row.at : latest), null);
    const label: HealthLabel = rows.length < MIN_HEALTH_REQUESTS ? "quiet"
      : successRate! < 0.5 ? "failing"
      : successRate! < 0.9 ? "degraded"
      : "healthy";
    const percent = successRate === null ? "" : `${Math.round(successRate * 100)}%`;
    const summary = label === "quiet"
      ? `${rows.length} request${rows.length === 1 ? "" : "s"} in the last 24 hours: not enough to judge.`
      : `${percent} of ${rows.length} requests succeeded in the last 24 hours${medianLatencyMs === null ? "" : `; median ${medianLatencyMs} ms`}.`;
    return { providerId, requests: rows.length, errors, successRate, medianLatencyMs, lastErrorAt, label, summary };
  }).sort((a, b) => b.requests - a.requests || a.providerId.localeCompare(b.providerId));
}
