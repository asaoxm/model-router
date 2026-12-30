import { describe, expect, it } from "vitest";
import type { IndexedModel } from "../../server/catalog/watch/epoch";
import { familyName, fitOn, groupFlip, groupInterval, holm, knownOn, lookBack, months, picks, previousModel, priceGroup } from "./place-study";

const model = (name: string, date: string, index: number, price?: number, organization = name.split(" ")[0]!): IndexedModel =>
  ({ name, organization, index, versions: [], facts: { names: [name], released: date, reasoning: true, ...(price ? { outputPerMTok: price } : {}) } });
/** Score follows date and price exactly, so a good method finds it. */
const world = (): IndexedModel[] => months("2024-06", "2026-12").flatMap((month, at) => [1, 4, 16].map((price, maker) =>
  model(`Maker${maker} Star ${at}`, `${month}-10`, 100 + at + 5 * Math.log(price), price)));

describe("study 2", () => {
  it("uses no model that came out later or too recently", () => {
    const all = world();
    expect(knownOn(all, "2026-03-12").at(-1)!.facts.released).toBe("2026-02-10");
    expect(knownOn(all, "2026-03-11").at(-1)!.facts.released).toBe("2026-01-10");
    // Changing the future must not change a guess.
    const before = lookBack(all).placed.filter(({ month }) => month <= "2026-03");
    const changed = all.map((entry) => entry.facts.released! >= "2026-03" ? { ...entry, index: 500 } : entry);
    const after = lookBack(changed).placed.filter(({ month }) => month <= "2026-03");
    expect(after.map(({ ours, priceGroup: group, previous, average, sd }) => [ours, group, previous, average, sd])).toEqual(before.map(({ ours, priceGroup: group, previous, average, sd }) => [ours, group, previous, average, sd]));
  });

  it("places models well when the facts decide the score, and names those it cannot place", () => {
    const { placed, unplaced } = lookBack([...world(), model("Mystery One", "2026-05-01", 150)]);
    expect(placed).toHaveLength(54);
    expect(unplaced).toEqual(["Mystery One"]);
    expect(Math.max(...placed.map(({ actual, ours }) => Math.abs(actual - ours)))).toBeLessThan(3);
  });

  it("follows the simple rules as written", () => {
    expect([familyName("Claude Opus 5.6"), familyName("Claude Opus 5 (high)"), familyName("GPT-6.3 Astra"), familyName("Qwen3.5-9B")]).toEqual(["claude opus", "claude opus", "gpt astra", "qwen"]);
    const known = [model("Acme Pro 1", "2025-01-01", 10, 1), model("Acme Pro 2", "2025-02-01", 20, 1), model("Acme Mini 2", "2025-03-01", 5, 1), model("Other X", "2025-03-01", 50, 9)];
    expect(previousModel(model("Acme Pro 3", "2025-09-01", 0, 1), known, known)).toBe(20);
    expect(previousModel(model("Acme Max 1", "2025-09-01", 0, 1), known, known)).toBe(5);
    expect(previousModel(model("New Z", "2025-09-01", 0), known, known)).toBe(21.25);
    expect(priceGroup(model("New Z", "2025-09-01", 0, 9), known.slice(0, 1))).toBe(10);
  });

  it("measures loss against the best model of the past year within the price limit", () => {
    const all = world();
    const rows = picks(all);
    expect(rows).toHaveLength(18 * 4);
    expect(rows.every(({ loss }) => Object.values(loss).every((value) => value >= 0))).toBe(true);
    const first = rows[0]!;
    // The dearest models are the best here. Waiting always misses the newest one; the estimate finds it once it has seen enough months.
    expect(first.loss.wait).toBeCloseTo(1);
    expect(rows.every(({ loss }) => loss.plain <= loss.wait + 1e-9)).toBe(true);
    expect(rows.at(-4)!.loss.plain).toBeCloseTo(0);
    expect(fitOn(all, "2025-07-01").cap).toBeLessThan(130);
  });

  it("treats a group as one draw", () => {
    const rows = ["a", "b", "c", "d", "e", "f"].flatMap((group) => [1, 1, 1].map((value) => ({ group, value })));
    expect(groupFlip(rows)).toBe(2 / 64);
    expect(groupFlip(rows.map((row) => ({ ...row, group: "one" })))).toBe(1);
    expect(groupInterval(rows)).toEqual([1, 1]);
    const adjusted = holm([0.04, 0.01, 0.03]);
    [0.06, 0.03, 0.06].forEach((value, at) => expect(adjusted[at]).toBeCloseTo(value));
  });
});
