import type { Tone } from "@/components/ui";
import type { BenchCandidate, BenchRunStatus } from "@/lib/api/schemas";
import { formatCost } from "@/lib/utils/format";

export function candidateKey(candidate: BenchCandidate): string {
  return candidate.kind === "model" ? `model:${candidate.modelId}` : `router:${candidate.routerId}`;
}

export function candidateLabel(candidate: BenchCandidate): string {
  return candidate.kind === "model" ? candidate.modelId : candidate.routerId;
}

/** Money is integer pico-USD per token internally; the UI speaks USD. */
export function formatPicoUsd(pico: number): string {
  return formatCost(pico / 1_000_000_000_000);
}

export const STATUS_LABEL: Record<BenchRunStatus, string> = {
  draft: "Draft",
  ready: "Ready",
  running: "Running",
  paused: "Paused",
  finalizing: "Finishing",
  completed: "Completed",
  cancelled: "Cancelled",
  failed: "Failed",
};

export const STATUS_TONE: Record<BenchRunStatus, Tone> = {
  draft: "neutral",
  ready: "neutral",
  running: "primary",
  paused: "warning",
  finalizing: "primary",
  completed: "success",
  cancelled: "neutral",
  failed: "error",
};

export const RUN_ACTIVE: ReadonlySet<BenchRunStatus> = new Set(["running", "finalizing"]);

export const ROUTER_CHOICES = [
  { id: "router/rules", label: "Rules" },
  { id: "router/cheapest", label: "Cheapest" },
  { id: "router/fastest", label: "Fastest" },
  { id: "router/tiny", label: "Small only" },
  { id: "router/large", label: "Large only" },
] as const;
