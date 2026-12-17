import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openSqliteBenchStore } from "../bench/core/local/sqlite";
import { MemoryBenchStore } from "../bench/core/memory";
import type { BenchStore } from "../bench/core/storage";
import {
  buildPreferenceIndex, labelInputSchema, MIN_PREFERENCE_COMPARISONS, PREFERENCE_WEIGHT, preferenceSignal,
  summarizeLabels, type PreferenceLabel,
} from "./labels";

function label(id: string, winner: string, models: string[], task = "code", createdAt = 1): PreferenceLabel {
  return {
    id, createdAt, promptHash: `hash-${id}`, task, winnerModelId: winner, prompt: null,
    candidates: models.map((modelId) => ({ modelId, providerId: "p" })),
  };
}

describe("preference index", () => {
  it("counts a comparison for every candidate and a win for the winner, per task", () => {
    const index = buildPreferenceIndex([
      label("1", "a", ["a", "b", "c"]),
      label("2", "a", ["a", "b"]),
      label("3", "b", ["a", "b"], "math"),
    ]);
    expect(index.get("code")?.get("a")).toEqual({ wins: 2, comparisons: 2, chanceWins: 1 / 3 + 1 / 2 });
    expect(index.get("code")?.get("b")).toEqual({ wins: 0, comparisons: 2, chanceWins: 1 / 3 + 1 / 2 });
    expect(index.get("code")?.get("c")).toEqual({ wins: 0, comparisons: 1, chanceWins: 1 / 3 });
    expect(index.get("math")?.get("b")?.wins).toBe(1);
  });

  it("stays silent below the minimum and rewards consistent winners over chance", () => {
    const labels = Array.from({ length: 6 }, (_, index) => label(String(index), "a", ["a", "b", "c"]));
    const few = buildPreferenceIndex(labels.slice(0, MIN_PREFERENCE_COMPARISONS - 1));
    expect(preferenceSignal(few, "code", "a")).toBeNull();

    const many = buildPreferenceIndex(labels);
    const winner = preferenceSignal(many, "code", "a")!;
    const loser = preferenceSignal(many, "code", "b")!;
    expect(winner.term).toBeGreaterThan(0);
    expect(winner.term).toBeLessThanOrEqual(PREFERENCE_WEIGHT);
    expect(loser.term).toBeLessThan(0);
    expect(preferenceSignal(many, "math", "a")).toBeNull();
  });

  it("does not treat an even two-way split as a preference", () => {
    const labels = Array.from({ length: 10 }, (_, index) => label(String(index), index % 2 ? "a" : "b", ["a", "b"]));
    expect(preferenceSignal(buildPreferenceIndex(labels), "code", "a")!.term).toBeLessThan(0);
  });

  it("summarizes rows with intervals and whether they affect ranking", () => {
    const rows = summarizeLabels(buildPreferenceIndex([label("1", "a", ["a", "b"]), label("2", "a", ["a", "b"]), label("3", "a", ["a", "b"])]));
    expect(rows.map((row) => [row.modelId, row.wins, row.comparisons, row.active])).toEqual([["a", 3, 3, true], ["b", 0, 3, true]]);
    expect(rows[0]!.low).toBeGreaterThan(0.4);
    expect(rows[0]!.high).toBe(1);
  });
});

describe("label input", () => {
  const base = { id: "turn-1", prompt: "Parse dates", candidates: [{ modelId: "a/x" }, { modelId: "b/y" }], winnerModelId: "a/x" };

  it("accepts a valid pick", () => {
    expect(labelInputSchema.safeParse(base).success).toBe(true);
  });

  it.each([
    ["a winner outside the candidates", { winnerModelId: "c/z" }],
    ["duplicate models", { candidates: [{ modelId: "a/x" }, { modelId: "a/x" }] }],
    ["routes instead of models", { candidates: [{ modelId: "a/x" }, { modelId: "router/smart" }] }],
    ["a single candidate", { candidates: [{ modelId: "a/x" }] }],
    ["unknown fields", { answer: "secret" }],
  ])("rejects %s", (_name, patch) => {
    expect(labelInputSchema.safeParse({ ...base, ...patch }).success).toBe(false);
  });
});

describe.each<[string, () => Promise<{ store: BenchStore; close: () => void }>]>([
  ["memory", async () => ({ store: new MemoryBenchStore(), close: () => undefined })],
  ["sqlite", async () => {
    const dir = mkdtempSync(join(tmpdir(), "labels-"));
    const store = openSqliteBenchStore(join(dir, "bench.db"));
    await store.migrate();
    return { store, close: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
  }],
])("%s label storage", (_name, open) => {
  it("upserts by id, lists newest first and deletes", async () => {
    const { store, close } = await open();
    try {
      await store.saveLabel(label("t1", "a", ["a", "b"], "code", 10));
      await store.saveLabel(label("t2", "b", ["a", "b"], "code", 20));
      await store.saveLabel({ ...label("t1", "b", ["a", "b", "c"], "math", 30), prompt: "kept" });

      const listed = await store.listLabels();
      expect(listed.map((row) => [row.id, row.winnerModelId, row.task])).toEqual([["t1", "b", "math"], ["t2", "b", "code"]]);
      expect(listed[0]!.candidates).toHaveLength(3);
      expect(listed[0]!.prompt).toBe("kept");
      expect(await store.listLabels(1)).toHaveLength(1);

      expect(await store.deleteLabel("t1")).toBe(true);
      expect(await store.deleteLabel("t1")).toBe(false);
      expect((await store.listLabels()).map((row) => row.id)).toEqual(["t2"]);
    } finally {
      close();
    }
  });
});
