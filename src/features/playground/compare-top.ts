import type { SmartRoutingResult } from "@/lib/api/schemas";
import type { Evidence } from "@/components/evidence-badge";

/** How many shortlisted models "Compare top 3" opens side by side. */
export const COMPARE_TOP_LIMIT = 3;

export interface ShortlistPick {
  modelId: string;
  /** Provider option the shortlist priced; the column pins it so the comparison is fair. */
  providerId: string;
  /** How strong the shortlist's reason for this model is. */
  evidence: Evidence;
}

/**
 * Picks the distinct models the router ranked highest among options this
 * gateway can run now. Catalog-only and native-API options are skipped: the
 * playground can't send to them.
 */
export function pickShortlist(result: SmartRoutingResult, limit = COMPARE_TOP_LIMIT): ShortlistPick[] {
  const picks: ShortlistPick[] = [];
  const seen = new Set<string>();
  for (const option of result.available) {
    if (!option.configured || option.surface !== "gateway" || seen.has(option.modelId)) continue;
    seen.add(option.modelId);
    picks.push({ modelId: option.modelId, providerId: option.providerId, evidence: option.evidence });
    if (picks.length === limit) break;
  }
  return picks;
}
