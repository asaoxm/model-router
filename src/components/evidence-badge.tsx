import { Badge, type Tone } from "@/components/ui";
import type { SmartRoutingResult } from "@/lib/api/schemas";

export type Evidence = SmartRoutingResult["available"][number]["evidence"];

/**
 * One wording for how strong a recommendation's evidence is, everywhere it
 * appears: the user's own picks first, then public measurements, then
 * estimates from catalog facts.
 */
export const EVIDENCE_LABEL: Record<Evidence, { label: string; tone: Tone; description: string }> = {
  user: { label: "Your picks", tone: "primary", description: "Ranked partly by the answers you picked as best for this kind of prompt." },
  benchmark: { label: "Measured", tone: "success", description: "Backed by published benchmark results for this kind of task." },
  catalog: { label: "Estimated", tone: "neutral", description: "Estimated from model size, price and capabilities. No task measurements yet." },
};

export function EvidenceBadge({ evidence }: { evidence: Evidence }) {
  const entry = EVIDENCE_LABEL[evidence];
  return (
    <span title={entry.description}>
      <Badge tone={entry.tone}>{entry.label}</Badge>
      <span className="sr-only">. {entry.description}</span>
    </span>
  );
}
