import { picoFromUsd } from "../../core/money";
import type { BenchRun } from "../core/schemas";
import type { BenchStore } from "../core/storage";

export type ReserveSpend = (maximum: number) => Promise<((actual: number) => Promise<void>) | null>;

export function runBudget(store: BenchStore, run: BenchRun, onDenied: () => void): ReserveSpend {
  const limit = picoFromUsd(run.config.budgetUsd);
  return async (maximum) => {
    if (!Number.isSafeInteger(maximum) || maximum < 0) throw new RangeError("Invalid benchmark price bound.");
    if (!(await store.reserveSpend(run.id, maximum, limit))) {
      const current = await store.getRun(run.id);
      if (current && ["running", "finalizing", "paused"].includes(current.status)) onDenied();
      return null;
    }
    return async (actual) => {
      await store.settleSpend(run.id, maximum, actual);
      if (actual > maximum) throw new Error("Provider-reported cost exceeded the reserved maximum.");
    };
  };
}
