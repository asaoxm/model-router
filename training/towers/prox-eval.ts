import { createRng, hashString } from "../../server/core/rng";
import { summarizeEvaluation, type EvaluationRow, type PairedEstimate } from "../eval/metrics";
import { fitLearnedBaselines } from "./learned-baselines";

export interface ProxPanelRow {
  id: string;
  cluster: string;
  prompt: string;
  subject: string;
  split: "train" | "development" | "sealed";
  scores: Readonly<Record<string, number>>;
}

const FIXED = "train-best-fixed";
const POLICIES = [FIXED, "hashed-logistic", "subject-specialist", "seeded-random"] as const;
const SEED = 20261130;

function pairedEffect(rows: readonly EvaluationRow[], policy: string): PairedEstimate | null {
  const comparison = summarizeEvaluation(rows, [FIXED, policy], { seed: SEED });
  if (comparison.strongestBaseline?.name === policy) return comparison.pairs[FIXED] ?? null;
  const pair = comparison.pairs[policy];
  if (!pair) return null;
  // The shared summary reports strongest minus comparator. Report policy minus fixed.
  return {
    ...pair,
    meanDifference: pair.meanDifference === null ? null : 0 - pair.meanDifference,
    interval: pair.interval ? { low: 0 - pair.interval.high, high: 0 - pair.interval.low } : null,
  };
}

function comparePolicies(
  train: readonly ProxPanelRow[],
  development: readonly ProxPanelRow[],
  eligible: readonly string[],
  stratifiedIntervals: boolean,
) {
  const fitted = fitLearnedBaselines(train.map(({ subject, ...row }) => ({ ...row, category: subject, split: "train" })));
  const developmentRows: EvaluationRow[] = development.map(({ id, cluster, prompt, subject, scores }) => {
    const ranks = fitted.rank({ id, cluster, prompt, category: subject }, eligible);
    return {
      promptHash: id,
      cluster,
      eligible,
      scores,
      picks: {
        [FIXED]: ranks.fixed,
        "hashed-logistic": ranks.logistic,
        "subject-specialist": ranks.specialist,
        "seeded-random": createRng(Number.parseInt(hashString(`${SEED}:${id}`), 16)).shuffle(eligible),
      },
      ...(stratifiedIntervals ? { strata: { subject } } : {}),
    };
  });
  return {
    development: summarizeEvaluation(developmentRows, POLICIES, { seed: SEED, stratifiedIntervals }),
    heldOutPassAtThree: Object.fromEntries(POLICIES.map((policy) => [policy, developmentRows.filter(({ picks, scores }) =>
      picks[policy]?.slice(0, 3).some((id) => scores[id] === 1)).length])),
    pairedToFixed: Object.fromEntries(POLICIES.filter((policy) => policy !== FIXED)
      .map((policy) => [policy, pairedEffect(developmentRows, policy)])),
  };
}

/** Compare policies on complete publisher-scored rows. Sealed rows contribute only identity checks and counts. */
export function evaluateProxPanel(rows: readonly ProxPanelRow[], candidates: readonly string[]) {
  const eligible = [...new Set(candidates)].sort();
  if (eligible.length < 2 || eligible.length !== candidates.length || eligible.some((id) => !id.trim())) {
    throw new Error("Publisher comparison needs multiple distinct model IDs.");
  }

  const counts = { train: 0, development: 0, sealed: 0 };
  const ids = new Set<string>();
  const splits = new Map<string, ProxPanelRow["split"]>();
  for (const row of rows) {
    if (!row.id.trim() || !row.cluster.trim() || ids.has(row.id)) throw new Error("Publisher row IDs must be distinct and nonempty.");
    const previousSplit = splits.get(row.cluster);
    if (previousSplit && previousSplit !== row.split) throw new Error("Publisher question cluster crosses a split boundary.");
    ids.add(row.id);
    splits.set(row.cluster, row.split);
    counts[row.split]++;
    if (row.split === "sealed") continue;
    if (Object.keys(row.scores).length !== eligible.length || eligible.some((id) => {
      const score = row.scores[id];
      return !Object.hasOwn(row.scores, id) || (score !== 0 && score !== 1);
    })) throw new Error("Publisher comparison requires one binary score per model for every train and development row.");
  }
  if (!counts.train || !counts.development) throw new Error("Publisher comparison needs distinct train and development rows.");

  const train = rows.filter(({ split }) => split === "train");
  const development = rows.filter(({ split }) => split === "development");
  const subjects = [...new Set(development.map(({ subject }) => subject))].sort();
  const subjectHoldout = subjects.flatMap((subject) => {
    const sourceRows = train.filter((row) => row.subject !== subject);
    if (sourceRows.length === 0) return [];
    const targetRows = development.filter((row) => row.subject === subject);
    return [{ subject, train: sourceRows.length, ...comparePolicies(sourceRows, targetRows, eligible, false) }];
  });

  return {
    counts,
    fittedOn: "train" as const,
    ...comparePolicies(train, development, eligible, true),
    subjectHoldout,
  };
}
