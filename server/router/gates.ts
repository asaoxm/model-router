/**
 * Hard gates for the static router.
 *
 * Every function here is pure and takes plain data. `filterEndpoints` composes
 * them; nothing in this module reads the clock, the network or the environment.
 *
 * Two principles keep the gates honest:
 *
 * 1. **Unknown is not a negative fact.** A provider whose data policy is unknown
 *    is not treated as training on data, and a model with no research entry is
 *    not treated as deprecated. Only an explicit fact can reject a candidate.
 * 2. **Staleness is a flag unless the caller opts in.** A 120-day-old price does
 *    not mean the model is gone; it means the trace should say so.
 */

export const DEFAULT_MAX_FACT_AGE_DAYS = 90;
export const DAY_MS = 24 * 60 * 60 * 1_000;

export interface GateOptions {
  /** Deprecated models are excluded unless this is explicitly true. */
  allowDeprecated?: boolean;
  /** Exclude candidates whose lifecycle/pricing facts are stale. */
  strictFreshness?: boolean;
  maxFactAgeDays?: number;
}

export interface GateProvider {
  id: string;
  dataPolicy: { trainsOnData: boolean | null; zdr: boolean };
}

/** The subset of a research profile the gates may act on. */
export interface GateResearchProfile {
  lifecycleStatus?: "active" | "preview" | "deprecated" | "retired" | "unknown";
  trainsOnData?: boolean | null;
  zeroRetention?: boolean | null;
  /** ISO timestamp of the newest fact in the profile. */
  updatedAt?: string | null;
}

export interface GateEndpoint {
  id: string;
  providerId: string;
  status: string;
  contextLength: number;
  supportedParameters: readonly string[];
  source?: { fetchedAt?: string };
}

export interface GateModel {
  id: string;
  modalities: { input: readonly string[] };
}

/**
 * Lifecycle gate. Catalog `status` already removes unavailable/deprecated
 * endpoints before this runs; the research lifecycle covers models the catalog
 * still lists but the knowledge base knows are being retired.
 */
export function lifecycleRejection(
  status: GateResearchProfile["lifecycleStatus"] | undefined,
  options: GateOptions = {},
): string | null {
  if (status === "retired") return "lifecycle_retired";
  if (status === "deprecated" && options.allowDeprecated !== true) return "lifecycle_deprecated";
  return null;
}

/**
 * Data policy gate. `zdr` demands proven zero retention; `data_collection:
 * deny` excludes anything that may train on the prompt. A null fact never
 * rejects.
 */
export function dataPolicyRejection(input: {
  zdr: boolean;
  denyCollection: boolean;
  provider: GateProvider | null;
  research: GateResearchProfile | null;
}): string | null {
  if (input.zdr) {
    if (input.provider?.dataPolicy.zdr !== true) return "zdr_required";
    if (input.research?.zeroRetention === false) return "zdr_required_research";
  }
  if (input.denyCollection) {
    if (input.provider?.dataPolicy.trainsOnData === true) return "data_collection_denied";
    if (input.research?.trainsOnData === true) return "data_collection_denied_research";
  }
  return null;
}

/**
 * Capability gate. These are contract requirements, so they are always hard:
 * dropping `tools` or `response_format` silently would change the response.
 */
export function capabilityRejection(input: {
  model: GateModel;
  endpoint: Pick<GateEndpoint, "supportedParameters">;
  requirements: { modalities?: readonly string[]; parameters?: readonly string[] };
  hasImages?: boolean;
  hasJsonSchema?: boolean;
}): string | null {
  const required = new Set<string>(input.requirements.parameters ?? []);
  if (input.hasImages || input.requirements.modalities?.includes("image")) required.add("image");
  if (input.hasJsonSchema) required.add("response_format");

  if ((input.hasImages || input.requirements.modalities?.includes("image")) && !input.model.modalities.input.includes("image")) {
    return "no_vision";
  }
  if (input.requirements.modalities?.includes("pdf") && !input.model.modalities.input.includes("pdf")) {
    return "no_pdf";
  }

  for (const parameter of required) {
    if (parameter === "image") {
      if (!input.model.modalities.input.includes("image")) return "no_vision";
      continue;
    }
    if (!input.endpoint.supportedParameters.includes(parameter)) return `missing_parameter_${parameter}`;
  }
  return null;
}

/** Context gate: estimated prompt plus the caller's output budget must fit. */
export function contextRejection(contextLength: number, promptTokens: number, maxTokens: number): string | null {
  if (contextLength <= 0) return null;
  return promptTokens + maxTokens > contextLength ? "context_too_small" : null;
}

/** Whole days between an ISO timestamp and `now`; null when unparseable. */
export function ageInDays(iso: string | null | undefined, now: number): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, Math.floor((now - parsed) / DAY_MS));
}

/**
 * Freshness flags for one candidate. Returns the fact names that are older than
 * the limit, never a rejection; `strictFreshness` turns a flag into one.
 */
export function staleFactNames(
  facts: readonly { name: string; retrievedAt: string | null | undefined }[],
  now: number,
  maxAgeDays: number = DEFAULT_MAX_FACT_AGE_DAYS,
): string[] {
  const stale: string[] = [];
  for (const fact of facts) {
    const age = ageInDays(fact.retrievedAt, now);
    if (age !== null && age > maxAgeDays) stale.push(fact.name);
  }
  return stale;
}

export interface ChainItem {
  modelId: string;
  endpoint: { id: string; providerId: string };
}

/**
 * Fallback diversity: keep the primary pick exactly where it is, prefer one
 * alternate model family for the second attempt, and never put more than
 * `maxPerProvider` endpoints from one provider in the chain. A first alternative
 * from a different family is what turns "fallback" into a real fallback instead
 * of the same vendor failing twice.
 */
export function diversifyChain<T extends ChainItem>(
  ordered: readonly T[],
  input: { familyOf: (modelId: string) => string | null; maxPerProvider?: number },
): T[] {
  if (ordered.length <= 1) return [...ordered];
  const maxPerProvider = input.maxPerProvider ?? 2;
  const primary = ordered[0]!;
  const primaryFamily = input.familyOf(primary.modelId);

  const out: T[] = [primary];
  const seen = new Set<string>([primary.endpoint.id]);
  const perProvider = new Map<string, number>([[primary.endpoint.providerId, 1]]);

  // Prefer a different family *and* a different provider; accept a different
  // family on the same provider if that is all the catalog offers.
  let alternateIndex = -1;
  for (let index = 1; index < ordered.length; index++) {
    const candidate = ordered[index]!;
    const family = input.familyOf(candidate.modelId);
    if (family !== null && primaryFamily !== null && family !== primaryFamily && candidate.endpoint.providerId !== primary.endpoint.providerId) {
      alternateIndex = index;
      break;
    }
  }
  if (alternateIndex === -1) {
    for (let index = 1; index < ordered.length; index++) {
      const family = input.familyOf(ordered[index]!.modelId);
      if (family !== null && primaryFamily !== null && family !== primaryFamily) {
        alternateIndex = index;
        break;
      }
    }
  }
  if (alternateIndex > 0) {
    const alternate = ordered[alternateIndex]!;
    out.push(alternate);
    seen.add(alternate.endpoint.id);
    perProvider.set(alternate.endpoint.providerId, (perProvider.get(alternate.endpoint.providerId) ?? 0) + 1);
  }

  for (let index = 1; index < ordered.length; index++) {
    if (index === alternateIndex) continue;
    const candidate = ordered[index]!;
    if (seen.has(candidate.endpoint.id)) continue;
    if ((perProvider.get(candidate.endpoint.providerId) ?? 0) >= maxPerProvider) continue;
    out.push(candidate);
    seen.add(candidate.endpoint.id);
    perProvider.set(candidate.endpoint.providerId, (perProvider.get(candidate.endpoint.providerId) ?? 0) + 1);
  }

  return out;
}
