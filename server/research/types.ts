/**
 * Research knowledge-base types. These are plain data shapes so the build step
 * (`server/research/build.ts`) can run in tests and scripts without a runtime.
 *
 * Every fact carries its source. A fact without a source is `null`; nothing is
 * filled in from memory.
 */

export const CATEGORIES = [
  "code",
  "math",
  "reasoning",
  "knowledge",
  "summarization",
  "long-context",
  "tool-use",
  "instruction-following",
  "multilingual",
  "vision",
  "creative",
  "general-chat",
] as const;
export type Category = (typeof CATEGORIES)[number];

export const TIERS = ["tiny", "small", "medium", "large", "frontier"] as const;
export type Tier = (typeof TIERS)[number];

/** A provider-published or official eval, then a third-party leaderboard, then inference. */
export type EvidenceLevel = "A" | "B" | "C" | "D";
export const EVIDENCE_RANK: Record<EvidenceLevel, number> = { A: 3, B: 2, C: 1, D: 0 };

export interface Fact<T> {
  value: T;
  source: string;
  retrievedAt: string;
  confidence: "high" | "medium" | "low";
}

export interface MetricEvidence {
  benchmark: string;
  metric: string;
  value: number;
  /** Fixed-anchor normalisation to 0..1, see `affinity.ts`. */
  normalised: number;
  sourceId: string;
  url: string;
  note?: string;
}

export interface CategoryProfile {
  /** 0..1, or null when there is no honest signal. */
  affinity: number | null;
  evidence: EvidenceLevel;
  /** Why this number exists: measured, inherited from a sibling, or a tier prior. */
  basis: string;
  metrics: MetricEvidence[];
}

export interface Offering {
  providerId: string;
  upstreamId: string;
  /** null when the provider publishes no price for the model. */
  inputPerMTok: number | null;
  outputPerMTok: number | null;
  contextWindow: number;
  maxOutput: number | null;
  quantization: string | null;
  status: "active" | "deprecated" | "unavailable";
}

export interface ResearchModel {
  id: string;
  name: string;
  vendor: string;
  family: string | null;
  aliases: string[];
  providerIds: Record<string, string>;
  lifecycle: {
    status: "active" | "preview" | "deprecated" | "retired" | "unknown";
    released: Fact<string> | null;
    deprecated: Fact<string> | null;
    retired: Fact<string> | null;
  };
  architecture: {
    parameters: number | null;
    activeParameters: number | null;
    openWeights: Fact<boolean> | null;
    license: Fact<string> | null;
  };
  modalities: { input: string[]; output: string[] };
  limits: {
    contextWindow: Fact<number> | null;
    maxOutput: Fact<number> | null;
    knowledgeCutoff: Fact<string> | null;
  };
  features: Record<string, Fact<boolean> | null>;
  pricing: {
    inputPerMTok: Fact<string> | null;
    outputPerMTok: Fact<string> | null;
    cachedReadPerMTok: Fact<string> | null;
    cachedWritePerMTok: Fact<string> | null;
    freeTier: boolean;
  };
  offerings: Offering[];
  performance: {
    throughputTokPerSec: Fact<number> | null;
    ttftMs: Fact<number> | null;
  };
  quirks: {
    maxTokensField: "max_tokens" | "max_completion_tokens" | null;
    unsupportedParams: string[];
    restrictions: string[];
  };
  dataPolicy: {
    trainsOnData: Fact<boolean> | null;
    zeroRetention: Fact<boolean> | null;
  };
  profile: {
    tier: Tier;
    categories: Record<Category, CategoryProfile>;
    goodFor: string[];
    avoidFor: string[];
    routingHints: string[];
  };
  provenance: {
    createdAt: string;
    updatedAt: string;
    sourceIds: string[];
  };
}

/** Compact runtime view. This is what the router loads, never the full JSONL. */
export interface ProfileEntry {
  id: string;
  tier: Tier;
  contextWindow: number;
  inputPerMTok: number;
  outputPerMTok: number;
  modalities: { input: string[]; output: string[] };
  features: string[];
  knowledgeCutoff: string | null;
  openWeights: boolean;
  /** category -> [affinity, evidenceCode] with A=3, B=2, C=1, D=0. */
  categories: Partial<Record<Category, [number, 0 | 1 | 2 | 3]>>;
  routingHints: string[];
  /**
   * Optional lifecycle and data-policy facts used by the hard gates. Older
   * artifacts do not carry them; absent means "unknown", never "bad".
   */
  lifecycleStatus?: "active" | "preview" | "deprecated" | "retired" | "unknown";
  trainsOnData?: boolean | null;
  zeroRetention?: boolean | null;
  /** ISO timestamp of the newest fact in this profile, for the staleness gate. */
  updatedAt?: string;
}

export interface ProfileIndexData {
  version: string;
  generatedAt: string;
  counts: {
    models: number;
    profiled: number;
    measured: number;
    vendors: number;
  };
  models: Record<string, ProfileEntry>;
}
