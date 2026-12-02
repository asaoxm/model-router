import { describe, expect, it } from "vitest";
import {
  DEFAULT_ALPHA,
  ewma,
  hasEnoughData,
  MemoryEndpointStatsStore,
  rankEndpoints,
  sortFromVariant,
  updateEndpointStat,
  type EndpointStat,
} from "./stats";

describe("EWMA", () => {
  it("starts at the first sample and then moves by alpha", () => {
    expect(ewma(null, 200)).toBe(200);
    expect(ewma(100, 200)).toBe(100 + DEFAULT_ALPHA * 100);
    expect(ewma(100, 200, 0.5)).toBe(150);
  });

  it("tracks latency, throughput and error rate together", () => {
    const first = updateEndpointStat(null, "e1", { ttfbMs: 100, tokensPerSec: 50, error: false }, 1_000);
    expect(first).toMatchObject({ ttfbMsEwma: 100, tokensPerSecEwma: 50, errorRateEwma: 0, sampleCount: 1 });
    const second = updateEndpointStat(first, "e1", { ttfbMs: 200, tokensPerSec: 10, error: true }, 2_000);
    expect(second.ttfbMsEwma).toBeCloseTo(120, 10);
    expect(second.tokensPerSecEwma).toBeCloseTo(42, 10);
    expect(second.errorRateEwma).toBeCloseTo(0.2, 10);
    expect(second.sampleCount).toBe(2);
    expect(second.updatedAt).toBe(2_000);
  });

  it("requires ten samples before the UI shows a number", () => {
    const stat: EndpointStat = {
      endpointId: "e",
      ttfbMsEwma: 100,
      tokensPerSecEwma: 10,
      errorRateEwma: 0,
      sampleCount: 9,
      updatedAt: 0,
    };
    expect(hasEnoughData(stat)).toBe(false);
    expect(hasEnoughData({ ...stat, sampleCount: 10 })).toBe(true);
    expect(hasEnoughData(null)).toBe(false);
  });

  it("stores and lists stats through the memory port", async () => {
    const store = new MemoryEndpointStatsStore();
    await store.set(updateEndpointStat(null, "a", { ttfbMs: 10, tokensPerSec: 5, error: false }, 1));
    expect((await store.get("a"))?.sampleCount).toBe(1);
    expect((await store.list(["a", "b"])).size).toBe(1);
  });
});

describe("ranking", () => {
  const endpoints = [{ id: "a" }, { id: "b" }, { id: "c" }];
  const stats = new Map<string, EndpointStat>([
    ["b", { endpointId: "b", ttfbMsEwma: 100, tokensPerSecEwma: 10, errorRateEwma: 0, sampleCount: 20, updatedAt: 0 }],
    ["c", { endpointId: "c", ttfbMsEwma: 50, tokensPerSecEwma: 20, errorRateEwma: 0, sampleCount: 20, updatedAt: 0 }],
  ]);

  it("orders by measured latency with missing stats last", () => {
    expect(rankEndpoints(endpoints, stats, "latency").map((e) => e.id)).toEqual(["c", "b", "a"]);
  });

  it("orders by measured throughput with missing stats last", () => {
    expect(rankEndpoints(endpoints, stats, "throughput").map((e) => e.id)).toEqual(["c", "b", "a"]);
  });

  it("keeps input order for ties and for endpoints without stats", () => {
    const tied = new Map(stats);
    tied.set("b", { ...tied.get("b")!, ttfbMsEwma: 50 });
    expect(rankEndpoints(endpoints, tied, "latency").map((e) => e.id)).toEqual(["b", "c", "a"]);
    expect(rankEndpoints(endpoints, new Map(), "latency").map((e) => e.id)).toEqual(["a", "b", "c"]);
  });

  it("maps routing variants to sorts", () => {
    expect(sortFromVariant("nitro")).toBe("throughput");
    expect(sortFromVariant("floor")).toBe("price");
    expect(sortFromVariant("free")).toBeNull();
  });
});
