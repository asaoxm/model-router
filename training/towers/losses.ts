type Point = { logit: number; target: number };
type Pair = { better: number; worse: number };
type Class = { logits: readonly number[]; target: number };

export interface TowerLossBatch {
  /** Only observed comparable scores belong here. */
  pointwise: readonly Point[];
  /** Each pair shares a prompt and scoring protocol. Omit ties and missing scores. */
  pairwise: readonly Pair[];
  task: readonly Class[];
  difficulty: readonly Class[];
  format: readonly Class[];
}

export type TowerLossWeights = Record<keyof TowerLossBatch, number>;

const finite = (value: number) => {
  if (!Number.isFinite(value)) throw new RangeError("Loss inputs must be finite.");
  return value;
};

function softplus(value: number): number {
  return Math.max(value, 0) + Math.log1p(Math.exp(-Math.abs(value)));
}

function meanLoss<T>(rows: readonly T[], lossFor: (row: T) => number): number | null {
  return rows.length === 0 ? null : rows.reduce((sum, row) => sum + lossFor(row) / rows.length, 0);
}

function classLoss({ logits, target }: Class): number {
  if (!Number.isInteger(target) || target < 0 || target >= logits.length) throw new RangeError("Invalid auxiliary target.");
  const peak = logits.reduce((max, score) => Math.max(max, finite(score)), -Infinity);
  return peak - logits[target]! + Math.log(logits.reduce((sum, score) => sum + Math.exp(score - peak), 0));
}

/**
 * Stable Bradley–Terry ranking, Bernoulli cross-entropy on observed soft
 * targets, and masked categorical cross-entropy for auxiliary supervision.
 */
export function towerLosses(batch: TowerLossBatch, weights: TowerLossWeights) {
  const losses = {
    pointwise: meanLoss(batch.pointwise, ({ logit, target }) => {
      finite(logit);
      if (!Number.isFinite(target) || target < 0 || target > 1) throw new RangeError("Pointwise target must be in [0, 1].");
      return softplus(logit) - logit * target;
    }),
    pairwise: meanLoss(batch.pairwise, ({ better, worse }) => softplus(finite(finite(worse) - finite(better)))),
    task: meanLoss(batch.task, classLoss),
    difficulty: meanLoss(batch.difficulty, classLoss),
    format: meanLoss(batch.format, classLoss),
  };

  let combined = 0;
  let supplied = false;
  for (const key of Object.keys(losses) as (keyof TowerLossBatch)[]) {
    const weight = finite(weights[key]);
    if (weight < 0) throw new RangeError("Loss weights must be nonnegative.");
    const loss = losses[key];
    if (loss === null || weight === 0) continue;
    combined += weight * loss;
    supplied = true;
  }
  return { ...losses, combined: supplied ? finite(combined) : null };
}
