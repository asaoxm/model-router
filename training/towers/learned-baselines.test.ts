import { describe, expect, it } from "vitest";
import { fitLearnedBaselines, type LearnedBaselineQuery, type LearnedBaselineRow } from "./learned-baselines";

const candidates = ["alpha", "beta"];

function trainRow(id: string, prompt: string, category: string, scores: Record<string, number>): LearnedBaselineRow {
  return { id, cluster: id, prompt, category, split: "train", scores };
}

function query(prompt: string, category: string): LearnedBaselineQuery {
  return { id: "held-out", cluster: "held-out-family", prompt, category };
}

const rows = Array.from({ length: 8 }, (_, index) => index + 1).flatMap((index) => [
  trainRow(`train-math-${index}`, `Calcular a soma numérica de ${index} e três.`, "math", { alpha: 1, beta: 0 }),
  trainRow(`train-writing-${index}`, `Compose a warm birthday greeting for Alex ${index}.`, "writing", { alpha: 0, beta: 1 }),
]);

describe("offline learned baseline comparisons", () => {
  it("applies stable global and shrinkage-based category rankings, with fallback for an unseen category", () => {
    const fitted = fitLearnedBaselines(rows);
    const writing = query("Adapt this birthday sentiment for a friend.", "writing");
    expect(fitted.rank(writing, ["beta", "untrained", "alpha", "alpha"])).toMatchObject({
      fixed: ["alpha", "beta"],
      specialist: ["beta", "alpha"],
    });
    expect(fitted.rank(query("Select a single best color.", "unseen"), candidates)).toMatchObject({
      fixed: candidates,
      specialist: candidates,
    });
  });

  it("learns Unicode lexical patterns and reproduces predictions after reordering sparse inputs", () => {
    const fitted = fitLearnedBaselines(rows);
    const reordered = fitLearnedBaselines([...rows].reverse().map((row) => ({
      ...row, scores: Object.fromEntries(Object.entries(row.scores).reverse()),
    })));
    const writing = query("Compose a warm birthday greeting for Rui.", "unseen");
    const math = query("Calcular a soma nume\u0301rica de onze e dezoito.", "unseen");
    expect(fitted.rank(writing, candidates).logistic).toEqual(["beta", "alpha"]);
    expect(fitted.rank(math, candidates).logistic).toEqual(["alpha", "beta"]);
    expect(reordered.rank(math, [...candidates].reverse())).toEqual(fitted.rank(math, candidates));
    expect(reordered.rank(writing, [...candidates].reverse())).toEqual(fitted.rank(writing, candidates));
  });

  it("rejects held-out training rows and refuses evaluation overlap", () => {
    const fit = fitLearnedBaselines(rows);
    const first = rows[0]!;
    const heldQuery = query("An independent task.", "math");
    const held = { ...heldQuery, split: "development", scores: { alpha: 0, beta: 1 } };
    expect(() => fitLearnedBaselines([...rows, held as unknown as LearnedBaselineRow])).toThrow(/only fit train rows/u);

    const { scores: _scores, split: _split, ...seen } = first;
    expect(() => fit.rank(seen, candidates)).toThrow(/appears in offline baseline training/u);
    expect(() => fit.rank({ ...query("A cluster sibling.", "math"), cluster: first.cluster }, candidates)).toThrow(/appears in offline baseline training/u);
    expect(() => fit.rank(query(`  ${first.prompt.toUpperCase().replaceAll(" ", "  ")}  `, "math"), candidates))
      .toThrow(/appears in offline baseline training/u);
    expect(fit.rank(held, candidates)).toEqual(fit.rank(heldQuery, candidates));
  });

  it("keeps explicit failures separate from absent scores", () => {
    const fitted = fitLearnedBaselines([
      trainRow("train-one", "One distinct task.", "general", { alpha: 0 }),
      trainRow("train-two", "A second task.", "general", { beta: 1 }),
    ]);
    expect(fitted.rank(query("A third task.", "general"), ["absent", "alpha", "beta"])).toEqual({
      fixed: ["beta", "alpha"],
      specialist: ["beta", "alpha"],
      logistic: ["beta", "alpha"],
    });
  });
});
