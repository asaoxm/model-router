import { describe, expect, it } from "vitest";
import { sha256 } from "../data/curation";
import { fitEmpiricalBaselines } from "./empirical";

const code = { id: "fixture/code", family: "code", sizeClass: "large" };
const chat = { id: "fixture/chat", family: "chat", sizeClass: "small" };
const sibling = { id: "fixture/code-new", family: "code", sizeClass: "large" };
const sources = [
  { dataset: "fixture-fit", status: "training", license: "CC0-1.0" },
  { dataset: "fixture-second", status: "training", license: "CC0-1.0" },
  { dataset: "fixture-pending", status: "training", license: null },
  { dataset: "autobench-arb-2026-10", status: "external-evaluation", license: "CC-BY-4.0" },
];

type Input = Parameters<typeof fitEmpiricalBaselines>[0];

function prompt(text: string, options: Partial<Input["prompts"][number]> = {}): Input["prompts"][number] {
  const promptHash = sha256(text);
  return {
    text, promptHash, cluster: promptHash, split: "train", references: [{ dataset: "fixture-fit", use: "training" }],
    ...options,
  };
}

function outcome(row: Input["prompts"][number], id: string, score: number,
  options: Partial<Input["outcomes"][number]> = {}): Input["outcomes"][number] {
  return {
    promptHash: row.promptHash, modelId: id, score, dataset: "fixture-fit", labelClass: "objective", protocol: "fixture-exact-v1",
    ...options,
  };
}

function fixture(): Input {
  const prompts = [
    prompt("Implement a Python function to sort a list of numbers."),
    prompt("Write the Python function that sorts a list of numbers."),
    prompt("Write a warm birthday greeting for a close friend."),
    prompt("Draft a warm birthday greeting to send to a friend."),
  ];
  return {
    prompts, sources, modelFeatures: [code, chat, sibling],
    outcomes: prompts.flatMap((row, index) => [outcome(row, code.id, index < 2 ? 1 : 0), outcome(row, chat.id, index < 2 ? 0 : 1)]),
  };
}

describe("offline empirical RouterLM baselines", () => {
  it("reports all controls unavailable when only AutoBench scores or unlicensed records exist", () => {
    const held = prompt("A held-out prompt.", {
      split: "external-test", references: [{ dataset: "autobench-arb-2026-10", use: "external-evaluation" }],
    });
    const pending = prompt("A pending prompt.", { references: [{ dataset: "fixture-pending", use: "training" }] });
    const fit = fitEmpiricalBaselines({
      prompts: [held, pending], sources, modelFeatures: [code, chat],
      outcomes: [outcome(held, code.id, 1, { dataset: "autobench-arb-2026-10", labelClass: "judge-score" }),
        outcome(pending, chat.id, 1, { dataset: "fixture-pending" })],
    });
    expect(fit).toMatchObject({ trainingOutcomes: 0, trainingModels: 0, trainingPrompts: 0, fitProtocol: null });
    expect(fit.unavailableReason).toMatch(/approved train data/u);
    const noPick = { modelId: null, reason: fit.unavailableReason };
    expect(fit.predict({ text: held.text }, [code.id, chat.id])).toEqual({
      popularity: noPick, matrixFactorization: noPick, knn: noPick,
    });
  });

  it("learns query-specific picks and is unchanged by reordering or adding held-out labels", () => {
    const data = fixture();
    const held = prompt("Can you implement a Python function to sort a list of numbers?", {
      split: "external-test", references: [{ dataset: "autobench-arb-2026-10", use: "external-evaluation" }],
    });
    const fit = fitEmpiricalBaselines(data);
    const replay = fitEmpiricalBaselines({
      ...data, sources: [...data.sources].reverse(), modelFeatures: [...data.modelFeatures].reverse(),
      prompts: [held, ...data.prompts].reverse(), outcomes: [
        outcome(held, code.id, 0, { dataset: "autobench-arb-2026-10" }),
        outcome(held, chat.id, 1, { dataset: "autobench-arb-2026-10" }),
        ...data.outcomes,
      ].reverse(),
    });
    expect(fit).toMatchObject({ trainingOutcomes: 8, trainingModels: 2, trainingPrompts: 4, unavailableReason: null });
    expect(replay).toMatchObject({ trainingOutcomes: 8 });
    const ids = [code.id, chat.id];
    const codePicks = fit.predict({ text: held.text }, ids);
    expect(codePicks.matrixFactorization.modelId).toBe(code.id);
    expect(codePicks.knn.modelId).toBe(code.id);
    expect(codePicks.popularity.modelId).toBe(chat.id);
    expect(replay.predict({ text: held.text }, ids.reverse())).toEqual(codePicks);
    const chatPicks = fit.predict({ text: "Could you write a warm birthday greeting for my friend?" }, ids);
    expect(chatPicks.matrixFactorization.modelId).toBe(chat.id);
    expect(chatPicks.knn.modelId).toBe(chat.id);
    const coldPicks = fit.predict({ text: held.text }, [sibling.id]);
    expect(coldPicks.matrixFactorization.modelId).toBe(sibling.id);
    expect(coldPicks.knn.modelId).toBeNull();
    expect(coldPicks.popularity.modelId).toBeNull();
  });

  it("holds out families and prompt clusters, quarantines conflicts, and preserves explicit zero scores", () => {
    const data = fixture();
    const shared = prompt("Fixture shared by two approved sources.", {
      references: data.sources.slice(0, 2).map(({ dataset }) => ({ dataset, use: "training" })),
    });
    const [first, second, third, fourth] = data.prompts;
    const held = prompt("A near-duplicate in development.", { split: "development", cluster: fourth.cluster });
    const fit = fitEmpiricalBaselines({
      ...data, heldOutFamilies: new Set(["CODE"]), prompts: [...data.prompts, shared, held],
      outcomes: [...data.outcomes, outcome(first, chat.id, 0), outcome(second, chat.id, 1, { labelClass: "weak-affinity" }),
        outcome(shared, chat.id, 1), outcome(shared, chat.id, 0, { dataset: "fixture-second" })],
    });
    expect(fit).toMatchObject({ trainingOutcomes: 3, trainingModels: 1, trainingPrompts: 3 });
    expect(fit.predict({ text: first.text }, [chat.id]).knn.reason).toMatch(/used for fitting/u);
    expect(fit.predict({ text: "A different phrasing.", cluster: third.cluster }, [chat.id]).knn.reason).toMatch(/used for fitting/u);
    const picks = fit.predict({ text: "Write a Python function to sort a list." }, [code.id, chat.id]);
    expect(picks.knn.modelId).toBe(chat.id);
    expect(picks.matrixFactorization.reason).toMatch(/two models and two prompt clusters/u);
  });

  it("requires an explicitly chosen protocol for mixed objective data or judge scores", () => {
    const data = fixture();
    const [first] = data.prompts;
    const raw = { ...data, outcomes: [...data.outcomes,
      outcome(first, code.id, 0.75, { protocol: "different-rubric" }),
      outcome(first, code.id, 0.5, { labelClass: "judge-score", protocol: "judge-v1" }),
    ] };
    expect(fitEmpiricalBaselines(raw).unavailableReason).toMatch(/Multiple approved objective scoring protocols/u);
    const fit = fitEmpiricalBaselines({ ...raw, fitProtocol: { labelClass: "judge-score", protocol: "judge-v1" } });
    expect(fit).toMatchObject({ trainingOutcomes: 1, fitProtocol: { labelClass: "judge-score", protocol: "judge-v1" } });
  });
});
