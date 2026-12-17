import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { combineProxPanels, projectProxShard, verifyProxBlob, type ProxShard } from "./prox-data";
import { evaluateProxPanel, type ProxPanelRow } from "./prox-eval";

const hash = "a".repeat(64);
function sample(id: number, src = "ori_mmlu-prehistory", question = `History question ${id}?`) {
  return {
    doc_hash: hash, prompt_hash: hash, target_hash: hash, exact_match: 1,
    resps: [["Do not copy the model answer"]],
    doc: {
      question_id: id, question_id_src: id, question, src, category: "history",
      answer: "A", cot_content: "Do not copy the explanation",
      option_0: "First option", option_1: "Second option",
      option_2: null, option_3: null, option_4: null, option_5: null, option_6: null, option_7: null, option_8: null, option_9: null,
    },
  };
}
function project(inputs: readonly unknown[]) {
  return projectProxShard(inputs.map((row) => JSON.stringify(row)).join("\n"), "history", inputs.length);
}
function shard(inputs: readonly unknown[]): ProxShard {
  return {
    subject: "history", source: { path: "fixture.jsonl", oid: "b".repeat(40), sha256: hash, size: 100 },
    taskHash: hash, ...project(inputs),
  };
}

describe("published MMLU-ProX intake", () => {
  it("keeps sanitized questions and binary scorers from the admitted lineage", () => {
    const { rows, counts } = project([sample(1), sample(2, "stemez-economics"), sample(3, "ori_mmlu-example", "Email alice@example.com")]);
    expect(counts).toEqual({ seen: 3, heldLineage: 1, quarantined: 1 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ sourceId: 1, score: 1, subject: "history" });
    expect(rows[0]!.prompt).toContain("A. First option\nB. Second option");
    expect(JSON.stringify(rows)).not.toMatch(/alice@|the model answer|the explanation/);
  });

  it("requires exact published bytes and rejects duplicated score identities", () => {
    const bytes = Buffer.from("score matrix\n");
    const file = { path: "fixture", size: bytes.length,
      oid: createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex") };
    expect(verifyProxBlob(bytes, file).oid).toBe(file.oid);
    expect(() => verifyProxBlob(Buffer.from("Score matrix\n"), file)).toThrow(/Git blob/);
    expect(() => project([sample(1), sample(1)])).toThrow(/source identity/);
  });

  it("rejects hash disagreements, missing candidates and overlap with earlier cohorts", () => {
    const common = sample(1);
    const mismatched = { ...sample(2), target_hash: "c".repeat(64) };
    const overlapping = sample(3, "ori_mmlu-history", "Which instrument was used there?");
    const panel = combineProxPanels([
      { modelId: "example/a", shards: [shard([common, sample(2), overlapping, sample(4)])] },
      { modelId: "example/b", shards: [shard([common, mismatched, overlapping])] },
    ], [project([overlapping]).rows[0]!.prompt]);
    expect(panel.coverage).toMatchObject({ matched: 2, incomplete: 1, changed: 1, excludedOverlap: 1, admitted: 1 });
  });
});

it("evaluates only measured development rows and rejects families crossing splits", () => {
  const row = (id: string, split: ProxPanelRow["split"], scores: Record<string, number>): ProxPanelRow =>
    ({ id, split, cluster: id, subject: "history", prompt: `Distinct historical question ${id}`, scores });
  const train = row("t", "train", { a: 1, b: 0 });
  const dev = row("d", "development", { a: 1, b: 0 });
  const sealed = row("s", "sealed", {});
  const evaluation = evaluateProxPanel([train, dev, sealed], ["a", "b"]);
  expect(evaluation.counts).toEqual({ train: 1, development: 1, sealed: 1 });
  expect(evaluation.development.baselines["train-best-fixed"]!.top1.meanScore).toBe(1);
  expect(() => evaluateProxPanel([train, { ...dev, cluster: train.cluster }], ["a", "b"])).toThrow(/cluster crosses/);

  const business = { ...row("bt", "train", { a: 0, b: 1 }), subject: "business" };
  const heldSubject = { ...dev, scores: { a: 0, b: 1 } };
  const folds = evaluateProxPanel([train, business, heldSubject, sealed], ["a", "b"]).subjectHoldout;
  expect(folds).toHaveLength(1);
  expect(folds[0]).toMatchObject({ subject: "history", train: 1 });
  expect(folds[0]!.development.baselines["train-best-fixed"]!.top1.meanScore).toBe(1);
});
