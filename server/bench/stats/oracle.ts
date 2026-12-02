export interface ModelOutcome {
  modelId: string;
  /** Used for routing accuracy; optional because the catalog may not know it. */
  sizeClass?: string;
  /** 0..1 */
  score: number;
  costPico: number;
}

export interface OraclePick extends ModelOutcome {
  /** True when it met the quality threshold rather than merely being the best available. */
  meetsThreshold: boolean;
}

/**
 * The oracle is the cheapest model that reaches the quality threshold. If no
 * model reaches it, the highest scorer wins (ties: cheapest). This is the
 * honest target a router is measured against.
 */
export function chooseOracle(outcomes: readonly ModelOutcome[], threshold: number): OraclePick | null {
  if (outcomes.length === 0) return null;
  const qualified = outcomes.filter((outcome) => outcome.score >= threshold);
  if (qualified.length > 0) {
    const best = [...qualified].sort((a, b) => a.costPico - b.costPico || b.score - a.score)[0]!;
    return { ...best, meetsThreshold: true };
  }
  const best = [...outcomes].sort((a, b) => b.score - a.score || a.costPico - b.costPico)[0]!;
  return { ...best, meetsThreshold: false };
}

export interface RoutedOutcome {
  taskId: string;
  /** The model the router actually served. */
  modelId: string;
  sizeClass?: string;
  costPico: number;
  score: number;
}

export interface OracleRegret {
  /** Mean extra spend per task versus the oracle. Can be negative. */
  avgExtraCostPico: number;
  /** Mean quality shortfall versus the oracle. Negative means better than the oracle. */
  avgQualityShortfall: number;
  /** Share of tasks where the router served the oracle model or one in its size class. */
  routingAccuracy: number;
  tasks: number;
}

export function oracleRegret(
  routed: readonly RoutedOutcome[],
  oracleByTask: ReadonlyMap<string, OraclePick>,
): OracleRegret | null {
  let extraCost = 0;
  let shortfall = 0;
  let matched = 0;
  let counted = 0;
  for (const outcome of routed) {
    const oracle = oracleByTask.get(outcome.taskId);
    if (!oracle) continue;
    counted++;
    extraCost += outcome.costPico - oracle.costPico;
    shortfall += oracle.score - outcome.score;
    const sameClass = Boolean(outcome.sizeClass && oracle.sizeClass && outcome.sizeClass === oracle.sizeClass);
    if (outcome.modelId === oracle.modelId || sameClass) matched++;
  }
  if (counted === 0) return null;
  return {
    avgExtraCostPico: extraCost / counted,
    avgQualityShortfall: shortfall / counted,
    routingAccuracy: matched / counted,
    tasks: counted,
  };
}
