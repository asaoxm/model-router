import type { RouteComparison } from "./plan";

/**
 * Pure text formatting for `npm run route`. The CLI does the I/O; this module
 * owns the wording so it can be unit tested without spawning a process.
 */

export interface ComparisonSummary {
  bestAvailable: string | null;
  bestOverall: string | null;
  sameSelection: boolean;
  lines: string[];
}

export function summarizeComparison(comparison: RouteComparison): ComparisonSummary {
  const lines: string[] = [];
  const available = comparison.available.plan?.attempts[0] ?? null;
  const overall = comparison.overall.plan?.attempts[0] ?? null;

  const bestAvailable = available ? `${available.modelId} via ${available.providerId}` : null;
  lines.push(
    bestAvailable
      ? `Best available: ${bestAvailable}`
      : `Best available: none — ${comparison.available.error?.message ?? "no compatible candidate"}`,
  );

  const bestOverall = overall ? `${overall.modelId} via ${overall.providerId}` : null;
  if (bestOverall) {
    const needs = comparison.overall.needs;
    lines.push(`Best overall: ${bestOverall}${needs.length ? ` — needs ${needs.join(", ")}` : ""}`);
  } else {
    lines.push(`Best overall: none — ${comparison.overall.error?.message ?? "no compatible candidate"}`);
  }

  if (comparison.sameSelection) {
    lines.push("Same pick: what you can reach is also the best overall.");
  } else if (available && overall) {
    lines.push(`Different pick: ${overall.modelId} is preferred once the missing provider is configured.`);
  }

  const { keyed, localUp, localDown } = comparison.availability;
  lines.push(
    `Availability: ${keyed.length} keyed, ${localUp.length} local up${
      localDown.length ? `, ${localDown.length} local not detected (${localDown.join(", ")})` : ""
    }.`,
  );

  const trace = comparison.available.plan?.trace ?? comparison.overall.plan?.trace ?? null;
  if (trace) {
    lines.push(
      `Sort: ${trace.sort} · attempts: ${comparison.available.plan?.attempts.length ?? 0} available / ${
        comparison.overall.plan?.attempts.length ?? 0
      } overall · category: ${trace.category ?? "n/a"}`,
    );
  }

  return { bestAvailable, bestOverall, sameSelection: comparison.sameSelection, lines };
}
