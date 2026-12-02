import { parse as parseYaml } from "yaml";
import { hashString } from "../core/rng";
import {
  CATEGORY_WEIGHTS,
  evidenceCode,
  measuredAffinity,
  profileCategory,
  round3,
  tierFor,
  tierRank,
  type BenchmarkKey,
} from "./affinity";
import { canonicalVendor, SignatureIndex, signature, vendorFromId } from "./signature";
import {
  CATEGORIES,
  type Category,
  type CategoryProfile,
  type Fact,
  type Offering,
  type ProfileEntry,
  type ProfileIndexData,
  type ResearchModel,
  type Tier,
} from "./types";

/**
 * Normalisation: raw public payloads -> one canonical research record per model.
 *
 * Everything is a pure function of the input payloads, so replaying the cached
 * raw files produces byte-identical JSONL. No network, no clock, no filesystem.
 */

export interface ModelsDevModel {
  id?: string;
  name?: string;
  family?: string;
  attachment?: boolean;
  reasoning?: boolean;
  tool_call?: boolean;
  structured_output?: boolean;
  temperature?: boolean;
  knowledge?: string;
  release_date?: string;
  last_updated?: string;
  modalities?: { input?: string[]; output?: string[] };
  open_weights?: boolean;
  limit?: { context?: number; output?: number };
  cost?: { input?: number; output?: number; cache_read?: number; cache_write?: number; request?: number };
  canonical_model_id?: string;
}

export interface ModelsDevProvider {
  id?: string;
  name?: string;
  api?: string;
  models?: Record<string, ModelsDevModel>;
}

export interface OpenRouterModel {
  id: string;
  name?: string;
  context_length?: number;
  pricing?: { prompt?: string; completion?: string; input_cache_read?: string; input_cache_write?: string };
  top_provider?: { max_completion_tokens?: number | null };
  knowledge_cutoff?: string | null;
  expiration_date?: string | null;
  architecture?: { input_modalities?: string[]; output_modalities?: string[] };
  supported_parameters?: string[];
  reasoning?: { supported_efforts?: string[] } | null;
}

export interface AiderRow {
  model?: string;
  pass_rate_2?: number;
  date?: string;
  dirname?: string;
}

export interface SwebenchEntry {
  model_display?: string;
  resolved?: number;
  agent?: string;
  date?: string;
  checked?: boolean;
  tags?: string[];
}

export interface SwebenchSplit {
  name?: string;
  results?: SwebenchEntry[];
}

export interface BuildInput {
  modelsDev: Record<string, ModelsDevProvider>;
  openrouter: { data?: OpenRouterModel[] };
  aiderYaml: string;
  swebench: SwebenchSplit[];
  retrievedAt: string;
}

export interface BuildStats {
  rawRows: number;
  canonicalModels: number;
  chatModels: number;
  rowsWithoutCanonicalId: number;
  openrouterModels: number;
  openrouterMatched: number;
  openrouterCreated: number;
  aiderRows: number;
  aiderMatched: number;
  aiderAmbiguous: number;
  swebenchRows: number;
  swebenchMatched: number;
  swebenchAmbiguous: number;
  measuredModels: number;
  evidence: Record<string, number>;
  vendors: Record<string, number>;
}

export interface BuildResult {
  records: ResearchModel[];
  index: ProfileIndexData;
  stats: BuildStats;
}

interface Aggregate {
  id: string;
  name: string;
  family: string | null;
  vendor: string;
  aliases: Set<string>;
  providerIds: Record<string, string>;
  modalitiesIn: Set<string>;
  modalitiesOut: Set<string>;
  context: number;
  maxOutput: number;
  inputPrice: number;
  outputPrice: number;
  cachedRead: number | null;
  cachedWrite: number | null;
  openWeights: boolean;
  features: Set<string>;
  knowledge: string | null;
  released: string | null;
  lastUpdated: string | null;
  offerings: Offering[];
  restrictions: Set<string>;
  status: "active" | "deprecated";
}

const FEATURE_KEYS = [
  "tools",
  "parallelTools",
  "structuredOutputs",
  "reasoning",
  "vision",
  "audio",
  "pdf",
  "promptCaching",
  "batch",
  "streaming",
  "fineTuning",
] as const;
type FeatureKey = (typeof FEATURE_KEYS)[number];

/** Provider rows that only re-sell another vendor's model are not vendors. */
const NOT_VENDORS = new Set([
  "openrouter",
  "vercel",
  "together",
  "togetherai",
  "deepinfra",
  "fireworks",
  "groq",
  "cerebras",
  "302ai",
  "agentrouter",
  "chutes",
  "huggingface",
  "replicate",
  "ollama",
  "lmstudio",
  "helicone",
  "nano-gpt",
  "llmgateway",
]);

/** Stable, readable vendor slugs for the ids we know how to map. */
const VENDOR_SLUGS: Record<string, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
  meta: "Meta",
  mistral: "Mistral",
  deepseek: "DeepSeek",
  alibaba: "Alibaba",
  "x-ai": "xAI",
  cohere: "Cohere",
  microsoft: "Microsoft",
  nvidia: "NVIDIA",
  amazon: "Amazon",
  moonshotai: "Moonshot",
  zhipuai: "Zhipu",
  minimax: "MiniMax",
  ibm: "IBM",
};

export function cleanName(raw: string): string {
  return raw
    .replace(/^[^:]{2,30}:\s*/, "")
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function addPrice(current: number, next: number | undefined): number {
  const value = Number(next ?? Number.POSITIVE_INFINITY);
  if (!Number.isFinite(value) || value < 0) return current;
  return Math.min(current, value);
}

function fact<T>(value: T, source: string, retrievedAt: string, confidence: Fact<T>["confidence"] = "medium"): Fact<T> {
  return { value, source, retrievedAt, confidence };
}

function decimal(value: number): string {
  return String(Number(value.toFixed(6)));
}

/** Parse the Aider leaderboard YAML into typed rows. */
export function parseAider(text: string): AiderRow[] {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  return raw.filter((row): row is AiderRow => typeof row === "object" && row !== null);
}

export function buildResearch(input: BuildInput): BuildResult {
  const aggregates = new Map<string, Aggregate>();
  const stats: BuildStats = {
    rawRows: 0,
    canonicalModels: 0,
    chatModels: 0,
    rowsWithoutCanonicalId: 0,
    openrouterModels: input.openrouter.data?.length ?? 0,
    openrouterMatched: 0,
    openrouterCreated: 0,
    aiderRows: 0,
    aiderMatched: 0,
    aiderAmbiguous: 0,
    swebenchRows: 0,
    swebenchMatched: 0,
    swebenchAmbiguous: 0,
    measuredModels: 0,
    evidence: {},
    vendors: {},
  };

  // 1. models.dev: one row per provider offering.
  for (const providerId of Object.keys(input.modelsDev).sort()) {
    const provider = input.modelsDev[providerId]!;
    for (const upstreamId of Object.keys(provider.models ?? {}).sort()) {
      const row = provider.models![upstreamId]!;
      stats.rawRows++;
      const outputs = row.modalities?.output ?? [];
      const inputs = row.modalities?.input ?? [];
      if (!outputs.includes("text") || !inputs.includes("text")) continue;

      const canonicalId = row.canonical_model_id ?? (row.id?.includes("/") ? row.id : null);
      if (!canonicalId) {
        stats.rowsWithoutCanonicalId++;
        continue;
      }

      // Unpriced models still exist and are callable (local or credit-based), so
      // they stay in the knowledge base with explicit null pricing.
      const rawPrompt = Number(row.cost?.input);
      const rawCompletion = Number(row.cost?.output);
      const price = Number.isFinite(rawPrompt) && rawPrompt >= 0 ? rawPrompt : Number.POSITIVE_INFINITY;
      const completion =
        Number.isFinite(rawCompletion) && rawCompletion >= 0 ? rawCompletion : Number.POSITIVE_INFINITY;

      let aggregate = aggregates.get(canonicalId);
      if (!aggregate) {
        aggregate = {
          id: canonicalId,
          name: cleanName(row.name ?? upstreamId),
          family: row.family ?? null,
          vendor: vendorFromId(canonicalId, providerId),
          aliases: new Set(),
          providerIds: {},
          modalitiesIn: new Set(),
          modalitiesOut: new Set(),
          context: 0,
          maxOutput: 0,
          inputPrice: Number.POSITIVE_INFINITY,
          outputPrice: Number.POSITIVE_INFINITY,
          cachedRead: null,
          cachedWrite: null,
          openWeights: false,
          features: new Set(),
          knowledge: null,
          released: null,
          lastUpdated: null,
          offerings: [],
          restrictions: new Set(),
          status: "active",
        };
        aggregates.set(canonicalId, aggregate);
      }

      if (!aggregate.family && row.family) aggregate.family = row.family;
      if (row.name && row.name.length < aggregate.name.length) aggregate.name = cleanName(row.name);
      for (const modality of inputs) aggregate.modalitiesIn.add(modality);
      for (const modality of outputs) aggregate.modalitiesOut.add(modality);
      aggregate.context = Math.max(aggregate.context, Number(row.limit?.context ?? 0));
      aggregate.maxOutput = Math.max(aggregate.maxOutput, Number(row.limit?.output ?? 0));
      // Cache prices belong to the same offer as the input price. Taking the
      // minimum of each independently can invent a cache price above the input
      // price, so the cheapest-input row owns the cache figures.
      if (price < aggregate.inputPrice) {
        aggregate.inputPrice = price;
        const cacheRead = Number(row.cost?.cache_read);
        aggregate.cachedRead = Number.isFinite(cacheRead) && cacheRead >= 0 && cacheRead <= price ? cacheRead : null;
        const cacheWrite = Number(row.cost?.cache_write);
        aggregate.cachedWrite = Number.isFinite(cacheWrite) && cacheWrite >= 0 ? cacheWrite : null;
      }
      aggregate.outputPrice = addPrice(aggregate.outputPrice, completion);
      if (row.open_weights === true) aggregate.openWeights = true;
      if (row.tool_call) aggregate.features.add("tools");
      if (row.structured_output) aggregate.features.add("structuredOutputs");
      if (row.reasoning) aggregate.features.add("reasoning");
      if (row.attachment) aggregate.features.add("vision");
      if (row.temperature === false) aggregate.restrictions.add("temperature unsupported");
      if (row.knowledge && (!aggregate.knowledge || row.knowledge > aggregate.knowledge)) aggregate.knowledge = row.knowledge;
      if (row.release_date && (!aggregate.released || row.release_date < aggregate.released)) aggregate.released = row.release_date;
      if (row.last_updated && (!aggregate.lastUpdated || row.last_updated > aggregate.lastUpdated)) {
        aggregate.lastUpdated = row.last_updated;
      }

      aggregate.providerIds[providerId] = upstreamId;
      if (upstreamId !== canonicalId && !upstreamId.includes("/")) aggregate.aliases.add(upstreamId);
      aggregate.offerings.push({
        providerId,
        upstreamId,
        inputPerMTok: Number.isFinite(price) && price >= 0 ? price : null,
        outputPerMTok: Number.isFinite(completion) && completion >= 0 ? completion : null,
        contextWindow: Number(row.limit?.context ?? 0),
        maxOutput: row.limit?.output ? Number(row.limit.output) : null,
        quantization: null,
        status: "active",
      });
    }
  }

  stats.canonicalModels = aggregates.size;
  stats.chatModels = aggregates.size;

  // 2. OpenRouter public list: enrich identity and provenance.
  const signatureIndex = new SignatureIndex(
    [...aggregates.values()].map((entry) => ({
      id: entry.id,
      vendor: entry.vendor,
      aliases: [...entry.aliases],
    })),
  );

  for (const model of input.openrouter.data ?? []) {
    const baseId = model.id.replace(/:(free|batch|thinking|extended)$/, "");
    const direct = aggregates.get(model.id) ?? aggregates.get(baseId);
    const match = direct ?? (signatureIndex.lookup(model.name ?? model.id) ?? null);
    let aggregate = match ? aggregates.get(match.id) : undefined;

    // A public entry with no models.dev twin is still a real, callable model.
    // Create it only when it is chat-capable, and never for a catalog variant
    // of an id we already have.
    if (!aggregate) {
      const outputs = model.architecture?.output_modalities ?? ["text"];
      const inputs = model.architecture?.input_modalities ?? ["text"];
      if (!outputs.includes("text") || !inputs.includes("text")) continue;
      aggregate = {
        id: baseId,
        name: cleanName(model.name ?? baseId),
        family: null,
        vendor: vendorFromId(baseId, "openrouter"),
        aliases: new Set(model.id !== baseId ? [model.id] : []),
        providerIds: { openrouter: model.id },
        modalitiesIn: new Set(inputs),
        modalitiesOut: new Set(outputs),
        context: Number(model.context_length ?? 0),
        maxOutput: Number(model.top_provider?.max_completion_tokens ?? 0),
        inputPrice: openRouterPrice(model.pricing?.prompt) ?? Number.POSITIVE_INFINITY,
        outputPrice: openRouterPrice(model.pricing?.completion) ?? Number.POSITIVE_INFINITY,
        cachedRead: null,
        cachedWrite: null,
        openWeights: false,
        features: new Set(),
        knowledge: model.knowledge_cutoff ?? null,
        released: null,
        lastUpdated: null,
        offerings: [
          {
            providerId: "openrouter",
            upstreamId: model.id,
            inputPerMTok: openRouterPrice(model.pricing?.prompt),
            outputPerMTok: openRouterPrice(model.pricing?.completion),
            contextWindow: Number(model.context_length ?? 0),
            maxOutput: model.top_provider?.max_completion_tokens ?? null,
            quantization: null,
            status: "active",
          },
        ],
        restrictions: new Set(),
        status: "active",
      };
      aggregates.set(baseId, aggregate);
      stats.openrouterCreated++;
    } else {
      stats.openrouterMatched++;
    }

    if (model.context_length) aggregate.context = Math.max(aggregate.context, model.context_length);
    if (model.top_provider?.max_completion_tokens) {
      aggregate.maxOutput = Math.max(aggregate.maxOutput, model.top_provider.max_completion_tokens);
    }
    const prompt = Number(model.pricing?.prompt);
    const completion = Number(model.pricing?.completion);
    if (Number.isFinite(prompt) && prompt >= 0 && prompt * 1_000_000 < aggregate.inputPrice) {
      aggregate.inputPrice = prompt * 1_000_000;
      const cached = Number(model.pricing?.input_cache_read);
      aggregate.cachedRead =
        Number.isFinite(cached) && cached >= 0 && cached * 1_000_000 <= prompt * 1_000_000
          ? cached * 1_000_000
          : null;
    }
    if (Number.isFinite(completion) && completion >= 0) aggregate.outputPrice = addPrice(aggregate.outputPrice, completion * 1_000_000);
    if (model.knowledge_cutoff && (!aggregate.knowledge || model.knowledge_cutoff > aggregate.knowledge)) {
      aggregate.knowledge = model.knowledge_cutoff;
    }
    const params = new Set(model.supported_parameters ?? []);
    if (params.has("tools")) aggregate.features.add("tools");
    if (params.has("response_format") || params.has("structured_outputs")) aggregate.features.add("structuredOutputs");
    if (params.has("reasoning") || params.has("include_reasoning")) aggregate.features.add("reasoning");
    for (const modality of model.architecture?.input_modalities ?? []) aggregate.modalitiesIn.add(modality);
    for (const modality of model.architecture?.output_modalities ?? []) aggregate.modalitiesOut.add(modality);
    if (model.expiration_date && Date.parse(model.expiration_date) <= Date.parse(input.retrievedAt)) {
      aggregate.status = "deprecated";
    }
    if (model.id !== aggregate.id) aggregate.aliases.add(model.id);
  }

  // 3. Benchmark observations, matched by conservative name signature.
  const observations = new Map<string, Partial<Record<BenchmarkKey, { value: number; agent?: string; date?: string }>>>();
  const addObservation = (
    id: string,
    key: BenchmarkKey,
    value: number,
    extra: { agent?: string; date?: string },
  ) => {
    if (!Number.isFinite(value) || value < 0 || value > 100) return;
    const entry = observations.get(id) ?? {};
    const previous = entry[key]?.value;
    if (previous === undefined || value > previous) entry[key] = { value, ...extra };
    observations.set(id, entry);
  };

  const aider = parseAider(input.aiderYaml);
  stats.aiderRows = aider.length;
  for (const row of aider) {
    if (!row.model || typeof row.pass_rate_2 !== "number") continue;
    const match = signatureIndex.lookup(row.model);
    if (!match) continue;
    stats.aiderMatched++;
    if (match.ambiguous) stats.aiderAmbiguous++;
    addObservation(match.id, "aider_polyglot", row.pass_rate_2, {
      ...(row.date ? { date: row.date } : {}),
    });
  }

  const verified = input.swebench.find((split) => (split.name ?? "").toLowerCase() === "verified");
  for (const entry of verified?.results ?? []) {
    const name = entry.model_display ?? entry.tags?.find((tag) => tag.startsWith("Model: "))?.slice(7);
    if (!name || typeof entry.resolved !== "number" || name.toLowerCase() === "multiple") continue;
    stats.swebenchRows++;
    const match = signatureIndex.lookup(name, entry.model_display?.split(" ")[0]);
    if (!match) continue;
    stats.swebenchMatched++;
    if (match.ambiguous) stats.swebenchAmbiguous++;
    addObservation(match.id, "swebench_verified", entry.resolved, {
      ...(entry.agent ? { agent: entry.agent } : {}),
      ...(entry.date ? { date: entry.date } : {}),
    });
  }

  // 4. Family bests first, so a measured sibling can raise a C inference.
  const measured = new Map<string, Partial<Record<Category, number>>>();
  for (const aggregate of aggregates.values()) {
    const raw = observations.get(aggregate.id) ?? {};
    const entry: Partial<Record<Category, number>> = {};
    for (const category of CATEGORIES) {
      const profile = measuredAffinity(category, raw);
      if (profile?.affinity !== null && profile) entry[category] = profile.affinity;
    }
    if (Object.keys(entry).length > 0) measured.set(aggregate.id, entry);
  }

  const familyBest = new Map<string, Partial<Record<Category, number>>>();
  for (const aggregate of aggregates.values()) {
    if (!aggregate.family) continue;
    const own = measured.get(aggregate.id) ?? {};
    const bucket = familyBest.get(aggregate.family) ?? {};
    for (const category of CATEGORIES) {
      const value = own[category];
      if (typeof value === "number" && (bucket[category] === undefined || value > bucket[category]!)) {
        bucket[category] = value;
      }
    }
    familyBest.set(aggregate.family, bucket);
  }

  // 5. Records.
  const records: ResearchModel[] = [];
  for (const aggregate of aggregates.values()) {
    const raw = observations.get(aggregate.id) ?? {};
    const sibling = aggregate.family ? familyBest.get(aggregate.family) : undefined;
    const tier = tierFor({ outputPricePerMTok: finiteOrZero(aggregate.outputPrice) });
    const supportsVision = aggregate.modalitiesIn.has("image");
    const measuredCategories = new Set<Category>();

    const categories = {} as Record<Category, CategoryProfile>;
    for (const category of CATEGORIES) {
      const measuredProfile = measuredAffinity(category, raw);
      if (measuredProfile) measuredCategories.add(category);
      const siblingAffinity = sibling?.[category];
      const supportsModality = category === "vision" ? supportsVision : true;
      categories[category] = profileCategory({
        category,
        tier,
        metrics: raw,
        ...(typeof siblingAffinity === "number" && !measuredProfile ? { siblingAffinity } : {}),
        supportsModality,
      });
    }

    // general-chat is the one category with no direct benchmark. Averaging
    // measured categories would double count code; use the tier prior unless a
    // benchmark actually feeds it.
    if (measuredCategories.size > 0) {
      for (const profile of Object.values(categories)) {
        if (profile.evidence === "B" && profile.affinity !== null) profile.basis = "measured:benchmark";
      }
    }

    const measuredAffinities = Object.entries(categories)
      .filter(([, profile]) => profile.evidence === "B" && profile.affinity !== null)
      .map(([category, profile]) => ({ category: category as Category, affinity: profile.affinity as number }));

    const goodFor = measuredAffinities
      .filter((entry) => entry.affinity >= 0.6)
      .sort((a, b) => b.affinity - a.affinity)
      .slice(0, 3)
      .map((entry) => entry.category);
    const avoidFor = Object.entries(categories)
      .filter(([, profile]) => profile.affinity !== null && profile.affinity <= 0.45)
      .map(([category]) => category)
      .slice(0, 3);

    const has = (feature: FeatureKey) => aggregate.features.has(feature);
    const features = {} as Record<FeatureKey, Fact<boolean> | null>;
    for (const key of FEATURE_KEYS) {
      if (key === "vision") features.vision = fact(supportsVision, "S1", input.retrievedAt);
      else if (key === "audio") features.audio = fact(aggregate.modalitiesIn.has("audio"), "S1", input.retrievedAt);
      else if (key === "pdf") features.pdf = fact(aggregate.modalitiesIn.has("pdf"), "S1", input.retrievedAt);
      else if (key === "tools") features.tools = fact(has("tools"), "S1", input.retrievedAt);
      else if (key === "structuredOutputs") features.structuredOutputs = fact(has("structuredOutputs"), "S1", input.retrievedAt);
      else if (key === "reasoning") features.reasoning = fact(has("reasoning"), "S1", input.retrievedAt);
      else if (key === "promptCaching") features.promptCaching = aggregate.cachedRead !== null ? fact(true, "S1", input.retrievedAt) : null;
      else features[key] = null;
    }
    // `vision` is also a request-supported parameter on some providers.
    if (has("vision")) features.vision = fact(true, "S1", input.retrievedAt);

    const pricing = {
      inputPerMTok: Number.isFinite(aggregate.inputPrice)
        ? fact(decimal(Math.max(0, aggregate.inputPrice)), "S1", input.retrievedAt)
        : null,
      outputPerMTok: Number.isFinite(aggregate.outputPrice)
        ? fact(decimal(Math.max(0, aggregate.outputPrice)), "S1", input.retrievedAt)
        : null,
      cachedReadPerMTok: aggregate.cachedRead !== null ? fact(decimal(aggregate.cachedRead), "S1", input.retrievedAt) : null,
      cachedWritePerMTok: aggregate.cachedWrite !== null ? fact(decimal(aggregate.cachedWrite), "S1", input.retrievedAt) : null,
      freeTier: finiteOrZero(aggregate.inputPrice) === 0 && finiteOrZero(aggregate.outputPrice) === 0,
    };

    const routingHints: string[] = [];
    if (pricing.inputPerMTok && pricing.outputPerMTok) {
      routingHints.push(`$${pricing.inputPerMTok.value}/$${pricing.outputPerMTok.value} per 1M in/out (cheapest offer)`);
    }
    if (aggregate.context > 0) routingHints.push(`${formatInt(aggregate.context)} token context`);
    if (has("reasoning")) routingHints.push("reasoning tokens can inflate cost");
    if (supportsVision) routingHints.push("accepts images");
    if (aggregate.openWeights) routingHints.push("open weights");
    if (measuredCategories.size === 0) routingHints.push("no benchmark evidence; score is a labelled prior");

    records.push({
      id: aggregate.id,
      name: aggregate.name || aggregate.id,
      vendor: aggregate.vendor,
      family: aggregate.family,
      aliases: [...aggregate.aliases].sort().slice(0, 24),
      providerIds: aggregate.providerIds,
      lifecycle: {
        status: aggregate.status,
        released: aggregate.released ? fact(aggregate.released, "S1", input.retrievedAt) : null,
        deprecated: aggregate.status === "deprecated" ? fact(aggregate.lastUpdated ?? input.retrievedAt, "S2", input.retrievedAt) : null,
        retired: null,
      },
      architecture: {
        parameters: null,
        activeParameters: null,
        openWeights: fact(aggregate.openWeights, "S1", input.retrievedAt),
        license: null,
      },
      modalities: {
        input: [...aggregate.modalitiesIn].sort(),
        output: [...aggregate.modalitiesOut].sort(),
      },
      limits: {
        contextWindow: aggregate.context > 0 ? fact(aggregate.context, "S1", input.retrievedAt) : null,
        maxOutput: aggregate.maxOutput > 0 ? fact(aggregate.maxOutput, "S1", input.retrievedAt) : null,
        knowledgeCutoff: aggregate.knowledge ? fact(aggregate.knowledge, "S1", input.retrievedAt) : null,
      },
      features,
      pricing,
      offerings: aggregate.offerings.sort((a, b) => a.providerId.localeCompare(b.providerId)),
      performance: { throughputTokPerSec: null, ttftMs: null },
      quirks: {
        maxTokensField: null,
        unsupportedParams: [...aggregate.restrictions].sort(),
        restrictions: [],
      },
      dataPolicy: { trainsOnData: null, zeroRetention: null },
      profile: { tier, categories, goodFor, avoidFor, routingHints: routingHints.slice(0, 6) },
      provenance: {
        createdAt: input.retrievedAt,
        updatedAt: input.retrievedAt,
        sourceIds: ["S1", "S2"],
      },
    });
  }

  records.sort((a, b) => a.id.localeCompare(b.id));

  const index = buildProfileIndex(records, input.retrievedAt);
  stats.canonicalModels = records.length;
  stats.chatModels = records.length;
  stats.evidence = {};
  for (const record of records) {
    const strongest = Math.max(
      ...CATEGORIES.map((category) => (record.profile.categories[category]?.evidence === "B" ? 2 : 1)),
    );
    stats.evidence[strongest === 2 ? "B" : "C"] = (stats.evidence[strongest === 2 ? "B" : "C"] ?? 0) + 1;
    if (strongest === 2) stats.measuredModels++;
    stats.vendors[record.vendor] = (stats.vendors[record.vendor] ?? 0) + 1;
  }

  return { records, index, stats };
}

export function buildProfileIndex(records: readonly ResearchModel[], generatedAt: string): ProfileIndexData {
  const models: Record<string, ProfileEntry> = {};
  let measured = 0;
  const vendors = new Set<string>();

  for (const record of records) {
    const categories: ProfileEntry["categories"] = {};
    let hasMeasured = false;
    for (const category of CATEGORIES) {
      const profile = record.profile.categories[category];
      if (!profile || profile.affinity === null) continue;
      if (profile.evidence === "B") hasMeasured = true;
      categories[category] = [round3(profile.affinity), evidenceCode(profile.evidence)];
    }
    if (hasMeasured) measured++;
    vendors.add(record.vendor);

    const features: string[] = [];
    for (const key of ["tools", "structuredOutputs", "reasoning", "vision", "audio", "pdf", "promptCaching"] as const) {
      if (record.features[key]?.value === true) features.push(key);
    }

    models[record.id] = {
      id: record.id,
      tier: record.profile.tier,
      contextWindow: record.limits.contextWindow?.value ?? 0,
      inputPerMTok: Number(record.pricing.inputPerMTok?.value ?? 0),
      outputPerMTok: Number(record.pricing.outputPerMTok?.value ?? 0),
      modalities: record.modalities,
      features,
      knowledgeCutoff: record.limits.knowledgeCutoff?.value ?? null,
      openWeights: record.architecture.openWeights?.value === true,
      categories,
      routingHints: record.profile.routingHints,
    };
  }

  return {
    version: `research-${generatedAt.slice(0, 10).replace(/-/g, "")}-${hashString(
      records.map((record) => record.id).join(","),
    )}`,
    generatedAt,
    counts: { models: records.length, profiled: Object.keys(models).length, measured, vendors: vendors.size },
    models,
  };
}

/** Category weights are exported for the report and the method doc. */
export function benchmarkWeights(): Record<string, Partial<Record<BenchmarkKey, number>>> {
  return Object.fromEntries(CATEGORIES.map((category) => [category, CATEGORY_WEIGHTS[category]]));
}

export function categoryOrder(): readonly Category[] {
  return CATEGORIES;
}

export function vendorLabel(vendor: string): string {
  return VENDOR_SLUGS[canonicalVendor(vendor)] ?? vendor;
}

export function isReseller(providerId: string): boolean {
  return NOT_VENDORS.has(providerId);
}

export function nameSignature(name: string): string {
  return signature(name);
}

export function tierValue(tier: Tier | string): number {
  return tierRank(tier as Tier);
}

function finiteOrZero(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

/** USD per token -> USD per 1M tokens, or null when the price is absent/sentinel. */
function openRouterPrice(value: string | undefined): number | null {
  if (value === undefined) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return parsed * 1_000_000;
}

function formatInt(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}
