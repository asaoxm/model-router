import { describe, expect, it } from "vitest";
import type { AccessKey } from "../../src/lib/api/schemas";
import { openSqliteBenchStore } from "../bench/core/local/sqlite";
import { MemoryAdminData, type AdminData } from "./key-store";

const key = (id: string, createdAt: number): AccessKey => ({
  id, name: id, note: null, prefix: "sk-mr-abc", createdAt, lastUsedAt: null, revokedAt: null,
  rateLimitPerMin: 5, monthlyCapUsd: null, privacy: "zdr", defaultRoute: "router/cheapest",
});

describe.each([
  ["memory", async () => new MemoryAdminData() as AdminData],
  ["sqlite", async () => {
    const store = openSqliteBenchStore(":memory:");
    await store.migrate();
    return store as AdminData;
  }],
])("%s access keys", (_name, open) => {
  it("finds keys by hash, records use, keeps rules, and hides revoked keys", async () => {
    const store = await open();
    await store.insertAccessKey(key("key_a", 1), "hash-a");
    await store.insertAccessKey(key("key_b", 2), "hash-b");
    await store.touchAccessKey("key_a", 99);

    expect(await store.findAccessKeyByHash("hash-a")).toMatchObject({ id: "key_a", lastUsedAt: 99, privacy: "zdr", defaultRoute: "router/cheapest" });
    expect(await store.findAccessKeyByHash("nope")).toBeNull();
    expect(await store.revokeAccessKey("key_a", 100)).toBe(true);
    expect(await store.revokeAccessKey("key_a", 101)).toBe(false);
    expect(await store.findAccessKeyByHash("hash-a")).toBeNull();
    expect((await store.listAccessKeys()).map((entry) => entry.id)).toEqual(["key_b"]);
  });

  it("sums spend per key", async () => {
    const store = await open();
    const log = (id: string, at: number, keyId: string | null) => store.saveRequestLog({
      id, at, requestedModel: "m", servedModel: "m", providerId: "p", providerName: "p", latencyMs: 1, promptTokens: 1,
      completionTokens: 1, costUsd: 0.000001, status: "ok", retried: false, attempts: [], trace: null, prompt: null, response: null, keyId,
    });
    await log("r1", 10, "key_a");
    await log("r2", 20, "key_a");
    await log("r3", 20, null);
    expect(await store.keySpendSince("key_a", 15)).toBe(1_000_000);
    expect(await store.keySpendSince("key_a", 0)).toBe(2_000_000);
  });
});
