import { describe, expect, it } from "vitest";
import type { BenchStore } from "../bench/core/storage";
import type { ProfileIndex } from "../research/index";
import { createClaimsApi } from "./claims-api";

function research(): ProfileIndex {
  return {
    version: "research-test",
    generatedAt: "2026-01-01T00:00:00.000Z",
    list: () => [
      { id: "a/measured", tier: "large", categories: { code: [0.9, 2] } },
      { id: "a/prior", tier: "small", categories: { code: [0.5, 1] } },
      { id: "a/no-claim", tier: "tiny", categories: {} },
    ],
  } as unknown as ProfileIndex;
}

function store(runs: unknown[]): BenchStore {
  return { listRuns: async () => runs } as unknown as BenchStore;
}

function get(path: string) {
  return new Request(`http://test${path}`);
}

describe("claims API", () => {
  it("labels evidence and joins locally measured scores", async () => {
    const api = createClaimsApi({
      research: () => research(),
      store: store([
        {
          status: "completed",
          summary: { candidates: [{ label: "a/measured", score: 0.75 }] },
        },
        { status: "running", summary: null },
      ]),
    });

    const response = await api.request(get("/claims?category=code"));
    const body = (await response.json()) as {
      supported: number;
      total: number;
      evidence: Record<string, number>;
      measuredLocally: number;
      models: Array<{ id: string; evidence: string | null; measured: { runs: number; score: number } | null }>;
    };

    expect(response.status).toBe(200);
    expect(body.total).toBe(3);
    expect(body.supported).toBe(1);
    expect(body.evidence).toMatchObject({ A: 0, B: 1, C: 1, D: 0, none: 1 });
    expect(body.measuredLocally).toBe(1);
    expect(body.models.find((model) => model.id === "a/measured")?.measured).toEqual({ runs: 1, score: 0.75 });
    expect(body.models.find((model) => model.id === "a/no-claim")?.evidence).toBeNull();
  });

  it("refuses an unknown category", async () => {
    const api = createClaimsApi({ research: () => research(), store: store([]) });
    const response = await api.request(get("/claims?category=nope"));
    expect(response.status).toBe(400);
  });

  it("says the index is unavailable on a runtime without it", async () => {
    const api = createClaimsApi({ research: () => null, store: store([]) });
    const response = await api.request(get("/claims"));
    expect(response.status).toBe(503);
  });
});
