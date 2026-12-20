import { describe, expect, it } from "vitest";
import type { RequestLog } from "../../src/lib/api/schemas";
import { openSqliteBenchStore } from "../bench/core/local/sqlite";
import { MemoryRequestLog, providerHealth, type RequestLogStore, type RequestSample } from "./request-log";

const log = (id: string, at: number, overrides: Partial<RequestLog> = {}): RequestLog => ({
  id, at, requestedModel: "m", servedModel: "m", providerId: "p", providerName: "P", latencyMs: 100,
  promptTokens: 10, completionTokens: 5, costUsd: 0.000001, status: "ok", retried: false, attempts: [],
  trace: null, prompt: null, response: null,
  features: { taskType: "chat", promptTokensEst: 10, hasImages: false, hasTools: false, hasJsonSchema: false, maxTokens: null },
  ...overrides,
});

const sample = (providerId: string, status: "ok" | "error", latencyMs = 100): RequestSample => ({
  id: `${providerId}-${Math.random()}`, at: 1, status, providerId, requestedModel: "m", servedModel: "m",
  latencyMs, promptTokens: 1, completionTokens: 1, costPico: 0, features: null,
});

describe("provider health", () => {
  it("labels providers from their recent success rate", () => {
    const rows = providerHealth([
      ...Array.from({ length: 10 }, () => sample("good", "ok", 200)),
      ...Array.from({ length: 8 }, () => sample("shaky", "ok")), sample("shaky", "error"), sample("shaky", "error"),
      sample("down", "ok"), ...Array.from({ length: 5 }, () => sample("down", "error")),
      sample("new", "error"),
    ]);
    const byId = Object.fromEntries(rows.map((row) => [row.providerId, row]));
    expect(byId.good).toMatchObject({ label: "healthy", successRate: 1, medianLatencyMs: 200 });
    expect(byId.good!.summary).toBe("100% of 10 requests succeeded in the last 24 hours; median 200 ms.");
    expect(byId.shaky!.label).toBe("degraded");
    expect(byId.down!.label).toBe("failing");
    expect(byId.new).toMatchObject({ label: "quiet", summary: "1 request in the last 24 hours: not enough to judge." });
  });
});

describe.each([
  ["memory", () => new MemoryRequestLog() as RequestLogStore],
  ["sqlite", () => openSqliteBenchStore(":memory:") as RequestLogStore],
])("%s request log", (_name, open) => {
  it("pages newest first, rolls up, prunes, and survives as SQL rows", async () => {
    const store = open();
    if ("migrate" in store) await (store as { migrate(): Promise<void> }).migrate();
    for (let i = 0; i < 5; i++) await store.saveRequestLog(log(`r${i}`, 1_000 + i * 1_000, i === 4 ? { status: "error", costUsd: 0 } : {}));

    const first = await store.listRequestLogs({ cursor: null, limit: 2 });
    expect(first.items.map((item) => item.id)).toEqual(["r4", "r3"]);
    expect(first.total).toBe(5);
    const second = await store.listRequestLogs({ cursor: first.nextCursor, limit: 2 });
    expect(second.items.map((item) => item.id)).toEqual(["r2", "r1"]);
    expect((await store.listRequestLogs({ cursor: null, limit: 10, status: "error" })).items.map((item) => item.id)).toEqual(["r4"]);
    expect((await store.getRequestLog("r2"))?.features?.taskType).toBe("chat");

    const rollup = await store.requestRollup(0, 10_000);
    expect(rollup).toEqual([{ start: 0, requests: 5, errors: 1, latencySum: 500, costPico: 4_000_000 }]);
    expect(await store.requestSpendSince(3_000)).toBe(2_000_000);
    expect((await store.listRequestSamples(2_000, 2)).map((row) => row.id)).toEqual(["r4", "r3"]);

    expect(await store.pruneRequestLogs(3_000)).toBe(2);
    expect(await store.clearRequestLogs()).toBe(3);
  });
});
