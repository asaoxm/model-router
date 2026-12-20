import type {
  Attempt,
  Capability,
  Endpoint,
  Model,
  Policy,
  PolicyVersion,
  Provider,
  RequestLog,
  RoutingTrace,
  Settings,
  Tier,
} from "@/lib/api/schemas";
import { defaultPolicy, planRouting } from "@/lib/routing/plan";

/* ------------------------------------------------------------------ */
/* Deterministic generation                                            */
/* ------------------------------------------------------------------ */

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const now = Date.now();
const DAY = 86_400_000;

/* ------------------------------------------------------------------ */
/* Providers                                                           */
/* ------------------------------------------------------------------ */

interface ProviderSeed {
  id: string;
  name: string;
  kind: "cloud" | "local";
  docsUrl?: string;
}

const PROVIDER_SEEDS: ProviderSeed[] = [
  { id: "openai", name: "OpenAI", kind: "cloud", docsUrl: "https://platform.openai.com" },
  { id: "anthropic", name: "Anthropic", kind: "cloud", docsUrl: "https://docs.anthropic.com" },
  { id: "google-ai", name: "Google AI Studio", kind: "cloud", docsUrl: "https://ai.google.dev" },
  { id: "vertex", name: "Google Vertex AI", kind: "cloud", docsUrl: "https://cloud.google.com/vertex-ai" },
  { id: "mistral", name: "Mistral AI", kind: "cloud", docsUrl: "https://docs.mistral.ai" },
  { id: "groq", name: "Groq", kind: "cloud", docsUrl: "https://console.groq.com" },
  { id: "together", name: "Together AI", kind: "cloud", docsUrl: "https://docs.together.ai" },
  { id: "fireworks", name: "Fireworks AI", kind: "cloud", docsUrl: "https://fireworks.ai" },
  { id: "deepinfra", name: "DeepInfra", kind: "cloud" },
  { id: "openrouter", name: "OpenRouter", kind: "cloud", docsUrl: "https://openrouter.ai" },
  { id: "cohere", name: "Cohere", kind: "cloud" },
  { id: "perplexity", name: "Perplexity", kind: "cloud" },
  { id: "xai", name: "xAI", kind: "cloud" },
  { id: "deepseek", name: "DeepSeek", kind: "cloud" },
  { id: "cerebras", name: "Cerebras", kind: "cloud" },
  { id: "sambanova", name: "SambaNova", kind: "cloud" },
  { id: "anyscale", name: "Anyscale", kind: "cloud" },
  { id: "replicate", name: "Replicate", kind: "cloud" },
  { id: "huggingface", name: "Hugging Face", kind: "cloud" },
  { id: "azure", name: "Azure OpenAI", kind: "cloud" },
  { id: "bedrock", name: "AWS Bedrock", kind: "cloud" },
  { id: "nous", name: "Nous Research", kind: "cloud" },
  { id: "hyperbolic", name: "Hyperbolic", kind: "cloud" },
  { id: "nebius", name: "Nebius", kind: "cloud" },
  { id: "novita", name: "Novita AI", kind: "cloud" },
  { id: "lepton", name: "Lepton", kind: "cloud" },
  { id: "baseten", name: "Baseten", kind: "cloud" },
  { id: "modal", name: "Modal", kind: "cloud" },
  { id: "runpod", name: "RunPod", kind: "cloud" },
  { id: "ollama", name: "Ollama", kind: "local", docsUrl: "https://ollama.com" },
  { id: "lmstudio", name: "LM Studio", kind: "local" },
  { id: "llamacpp", name: "llama.cpp", kind: "local" },
  { id: "vllm", name: "vLLM", kind: "local" },
  { id: "jan", name: "Jan", kind: "local" },
  { id: "localai", name: "LocalAI", kind: "local" },
  { id: "textgen", name: "Text Generation WebUI", kind: "local" },
  { id: "koboldcpp", name: "KoboldCpp", kind: "local" },
  { id: "mlx", name: "MLX", kind: "local" },
  { id: "llamafile", name: "llamafile", kind: "local" },
];

const rand = mulberry32(20261020);
const pick = <T,>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;
const between = (min: number, max: number) => min + rand() * (max - min);

export const PROVIDERS: Provider[] = PROVIDER_SEEDS.map((seed, index) => {
  const local = seed.kind === "local";
  // Local runtimes are always ready; a handful of cloud providers are missing
  // keys so the console has honest empty states to show.
  const missingKey = !local && (index === 18 || index === 24 || index === 27 || index === 39);
  const degraded = !local && (index === 6 || index === 21);
  const paused = !local && index === 33;
  return {
    id: seed.id,
    name: seed.name,
    kind: seed.kind,
    status: missingKey ? "missing_key" : paused ? "paused" : degraded ? "degraded" : "ready",
    keySet: !missingKey,
    keyTail: !local && !missingKey ? `…${String(1000 + index * 37).slice(-4)}` : null,
    modelCount: 0,
    docsUrl: seed.docsUrl ?? null,
    secretName: local ? null : `PROVIDER_KEY_${seed.id.toUpperCase().replace(/-/g, "_")}`,
    baseUrl: local ? `http://127.0.0.1:${8000 + index}/v1` : `https://api.${seed.id}.example/v1`,
    dataPolicy: {
      trainsOnData: false,
      retention: local ? "none" : "unknown",
      zdr: local,
    },
    health: degraded
      ? { label: "degraded", summary: "82% of 40 requests succeeded in the last 24 hours; median 910 ms." }
      : paused
        ? { label: "failing", summary: "31% of 16 requests succeeded in the last 24 hours; median 2400 ms." }
        : null,
  };
});

/* ------------------------------------------------------------------ */
/* Models                                                              */
/* ------------------------------------------------------------------ */

interface Family {
  author: string;
  bases: string[];
  caps: Capability[];
}

const FAMILIES: Family[] = [
  { author: "meta-llama", bases: ["llama-3.3", "llama-3.2", "llama-4-scout", "llama-3.1"], caps: ["tools", "json"] },
  { author: "mistralai", bases: ["mistral-large", "mistral-small", "mixtral", "codestral", "pixtral"], caps: ["tools", "json"] },
  { author: "qwen", bases: ["qwen2.5", "qwen3", "qwq", "qwen2.5-coder", "qwen2-vl"], caps: ["tools", "json"] },
  { author: "google", bases: ["gemini-2.0-flash", "gemini-2.5-pro", "gemma-3", "gemini-2.5-flash"], caps: ["tools", "vision"] },
  { author: "openai", bases: ["gpt-4o", "gpt-4o-mini", "o3-mini", "gpt-4.1", "o4-mini"], caps: ["tools", "json", "vision"] },
  { author: "anthropic", bases: ["claude-sonnet-4", "claude-haiku-3.5", "claude-opus-4"], caps: ["tools", "vision"] },
  { author: "deepseek-ai", bases: ["deepseek-r1", "deepseek-v3", "deepseek-coder"], caps: ["reasoning", "json"] },
  { author: "microsoft", bases: ["phi-4", "phi-3.5-mini", "wizardlm-2"], caps: ["json"] },
  { author: "nvidia", bases: ["nemotron-4", "llama-3.1-nemotron"], caps: ["tools"] },
  { author: "cohere", bases: ["command-r-plus", "command-r", "aya-expanse"], caps: ["tools", "json"] },
  { author: "x-ai", bases: ["grok-3", "grok-2-vision"], caps: ["tools", "vision"] },
  { author: "moonshotai", bases: ["kimi-k2", "moonshot-v1"], caps: ["tools"] },
  { author: "zhipuai", bases: ["glm-4", "glm-4v"], caps: ["tools", "vision"] },
  { author: "01-ai", bases: ["yi-1.5", "yi-vision"], caps: ["vision"] },
  { author: "tiiuae", bases: ["falcon-3", "falcon-2"], caps: [] },
  { author: "bigcode", bases: ["starcoder2", "smol-code"], caps: [] },
  { author: "allenai", bases: ["olmo-2", "tulu-3"], caps: ["json"] },
  { author: "amazon", bases: ["nova-pro", "nova-lite", "titan-text"], caps: ["tools", "vision"] },
  { author: "bytedance", bases: ["seed-oss", "ui-tars"], caps: ["tools"] },
  { author: "baidu", bases: ["ernie-4.0", "ernie-speed"], caps: ["tools"] },
  { author: "minimax", bases: ["minimax-text-01", "abab-7"], caps: ["tools"] },
  { author: "liquid", bases: ["lfm-40b", "lfm-3b"], caps: [] },
  { author: "ibm", bases: ["granite-3.1", "granite-code"], caps: ["json"] },
  { author: "perplexity", bases: ["sonar-pro", "sonar-reasoning"], caps: ["reasoning"] },
];

const SIZES = ["0.5", "1.5", "3", "7", "8", "13", "14", "22", "32", "34", "70", "72", "110", "123", "235", "405"];
const FLAVORS = ["instruct", "chat", "base", "vision", "reasoning", "coder", "mini", "preview", "embed"];

function tierFor(size: number, price: number): Tier {
  if (size <= 8 || price < 0.6) return "small";
  if (size <= 40 || price < 4) return "medium";
  return "large";
}

const MODELS: Model[] = [];
{
  const seen = new Set<string>();
  let cursor = 0;
  // 24 families x 50 = 1,200 models.
  for (let round = 0; round < 50; round++) {
    for (const family of FAMILIES) {
      const base = family.bases[round % family.bases.length]!;
      const size = Number(SIZES[(round * 3 + cursor) % SIZES.length]!);
      const flavor = FLAVORS[(round + cursor) % FLAVORS.length]!;
      let slug = `${base}-${size}b-${flavor}`;
      let n = 2;
      while (seen.has(`${family.author}/${slug}`)) {
        slug = `${base}-${size}b-${flavor}-${n++}`;
      }
      seen.add(`${family.author}/${slug}`);
      cursor++;

      const inputPrice = Number((size * 0.0075 * between(0.6, 1.5)).toFixed(3));
      const outputPrice = Number((inputPrice * between(2, 4)).toFixed(3));
      const caps = new Set<Capability>(family.caps);
      if (flavor === "vision") caps.add("vision");
      if (flavor === "reasoning") caps.add("reasoning");
      if (flavor === "coder") caps.add("json");
      if (flavor === "embed") caps.add("embedding");
      if (rand() > 0.6) caps.add("json");
      const contextWindow = pick([8192, 16384, 32768, 65536, 131072, 200_000, 1_000_000]);
      const releasedAt = now - Math.floor(between(5, 700)) * DAY;
      MODELS.push({
        id: `${family.author}/${slug}`,
        author: family.author,
        slug,
        name: slug,
        description:
          flavor === "embed"
            ? "Embedding model for search and retrieval."
            : `${base} ${size}B ${flavor} variant served through the gateway.`,
        contextWindow,
        maxOutput: Math.min(contextWindow, pick([4096, 8192, 16384, 32768])),
        capabilities: [...caps],
        inputPricePerMTok: inputPrice,
        outputPricePerMTok: outputPrice,
        providerCount: 0,
        ready: false,
        tier: tierFor(size, inputPrice),
        releasedAt,
        family: `${family.author}/${base}`,
        modalities: {
          input: caps.has("vision") ? ["text", "image"] : ["text"],
          output: ["text"],
        },
        openWeights: rand() > 0.45,
        aliases: [],
      });
    }
  }
}

const ENDPOINTS: Endpoint[] = [];
{
  const providersWithKeys = PROVIDERS.filter((p) => p.keySet);
  MODELS.forEach((model, index) => {
    const count = 1 + Math.floor(rand() * 4);
    const used = new Set<string>();
    for (let i = 0; i < count; i++) {
      const provider = providersWithKeys[(index * 7 + i * 3) % providersWithKeys.length]!;
      if (used.has(provider.id)) continue;
      used.add(provider.id);
      const local = provider.kind === "local";
      const status = provider.status === "ready" ? "ready" : provider.status === "degraded" ? "degraded" : "paused";
      ENDPOINTS.push({
        id: `${model.id}::${provider.id}`,
        modelId: model.id,
        providerId: provider.id,
        providerName: provider.name,
        providerModelId: local ? model.slug.replace(/-instruct$/, "") : model.slug,
        contextWindow: Math.max(4096, Math.round(model.contextWindow * between(0.6, 1))),
        // Local runtimes cost nothing to run, so "Free" is a real filter.
        inputPricePerMTok: local ? 0 : Number((model.inputPricePerMTok * between(0.7, 1.4)).toFixed(3)),
        outputPricePerMTok: local ? 0 : Number((model.outputPricePerMTok * between(0.75, 1.35)).toFixed(3)),
        quantization: local ? pick(["Q4_K_M", "Q5_K_M", "Q8_0", null]) : rand() > 0.8 ? pick(["fp8", "int8"]) : null,
        status: local ? "ready" : status,
        local,
        latencyMs: Math.round(local ? between(120, 900) : between(180, 2400)),
        maxCompletionTokens: model.maxOutput,
        cacheReadPricePerMTok: local ? 0 : Number((model.inputPricePerMTok * 0.1).toFixed(3)),
        cacheWritePricePerMTok: local ? 0 : Number((model.inputPricePerMTok * 0.25).toFixed(3)),
        supportedParameters: supportedParametersFor(model),
        source: { name: "mock-catalog", confidence: "medium", fetchedAt: new Date(now).toISOString() },
      });
    }
    if (used.size === 0) {
      // Ensure every model has at least one option even when provider slots collide.
      const provider = providersWithKeys[index % providersWithKeys.length]!;
      ENDPOINTS.push({
        id: `${model.id}::${provider.id}`,
        modelId: model.id,
        providerId: provider.id,
        providerName: provider.name,
        providerModelId: model.slug,
        contextWindow: model.contextWindow,
        inputPricePerMTok: model.inputPricePerMTok,
        outputPricePerMTok: model.outputPricePerMTok,
        quantization: null,
        status: "ready",
        local: provider.kind === "local",
        latencyMs: Math.round(between(200, 1500)),
        maxCompletionTokens: model.maxOutput,
        cacheReadPricePerMTok: provider.kind === "local" ? 0 : Number((model.inputPricePerMTok * 0.1).toFixed(3)),
        cacheWritePricePerMTok: provider.kind === "local" ? 0 : Number((model.inputPricePerMTok * 0.25).toFixed(3)),
        supportedParameters: supportedParametersFor(model),
        source: { name: "mock-catalog", confidence: "medium", fetchedAt: new Date(now).toISOString() },
      });
    }
    const eps = ENDPOINTS.filter((e) => e.modelId === model.id);
    model.providerCount = eps.length;
    model.ready = eps.some((e) => e.status === "ready");
    // List price is the cheapest available option for this model.
    model.inputPricePerMTok = Math.min(...eps.map((e) => e.inputPricePerMTok));
    model.outputPricePerMTok = Math.min(...eps.map((e) => e.outputPricePerMTok));
  });
  // A real-looking local model, named the way the gateway names discovered
  // Ollama models. Added after generation with fixed values, so the seeded
  // catalog above is unchanged.
  const local: Model = {
    id: "ollama/qwen3.5-2b", author: "ollama", slug: "qwen3.5-2b", name: "qwen3.5:2b",
    description: "Local Qwen 3.5 2B through Ollama. Free to run; thinking is turned off in Playground.",
    contextWindow: 32_768, maxOutput: 8_192, capabilities: ["reasoning", "json"],
    inputPricePerMTok: 0, outputPricePerMTok: 0, providerCount: 1, ready: true, tier: "small",
    releasedAt: now - 30 * DAY, family: "ollama/qwen3.5", modalities: { input: ["text"], output: ["text"] },
    openWeights: true, aliases: [],
  };
  MODELS.push(local);
  ENDPOINTS.push({
    id: `${local.id}::ollama`, modelId: local.id, providerId: "ollama", providerName: "Ollama", providerModelId: "qwen3.5:2b",
    contextWindow: 32_768, inputPricePerMTok: 0, outputPricePerMTok: 0, quantization: "Q4_K_M", status: "ready", local: true,
    latencyMs: 420, maxCompletionTokens: 8_192, cacheReadPricePerMTok: 0, cacheWritePricePerMTok: 0,
    supportedParameters: supportedParametersFor(local),
    source: { name: "mock-catalog", confidence: "high", fetchedAt: new Date(now).toISOString() },
  });
  for (const provider of PROVIDERS) {
    provider.modelCount = ENDPOINTS.filter((e) => e.providerId === provider.id).length;
  }
}

function supportedParametersFor(model: Model): string[] {
  const parameters = ["temperature", "max_tokens"];
  if (model.capabilities.includes("tools")) parameters.push("tools");
  if (model.capabilities.includes("reasoning")) parameters.push("reasoning");
  if (model.capabilities.includes("json")) parameters.push("response_format");
  return parameters;
}

export function endpointsForModel(modelId: string): Endpoint[] {
  return ENDPOINTS.filter((e) => e.modelId === modelId);
}

export { MODELS, ENDPOINTS };

/* ------------------------------------------------------------------ */
/* Mutable store (persisted to localStorage in the browser)            */
/* ------------------------------------------------------------------ */

export interface MockState {
  policy: Policy;
  versions: PolicyVersion[];
  settings: Settings;
  keys: Array<{
    id: string;
    name: string;
    note: string | null;
    prefix: string;
    createdAt: number;
    lastUsedAt: number | null;
    privacy?: "any" | "zdr" | "local";
    defaultRoute?: string | null;
    monthlyCapUsd?: number | null;
  }>;
  keySecrets: Record<string, string>;
  providerKeys: Record<string, string>;
  runtime: "local" | "worker";
  authenticated: boolean;
  catalogUpdatedAt: number;
  catalogVersion: string;
  providerTests: Record<string, number>;
}

const STORE_KEY = "mr.mock.state.v1";

function seedState(): MockState {
  const policy = defaultPolicy();
  return {
    policy,
    versions: [
      { id: "ver-2", createdAt: now - 2 * DAY, policy, note: "Balanced default" },
      {
        id: "ver-1",
        createdAt: now - 9 * DAY,
        policy: { ...policy, preset: "cheapest", rules: [], fallbacks: policy.fallbacks.slice(0, 2) },
        note: "Cheapest only",
      },
    ],
    settings: { keepRequestLog: true, storePrompts: false, retentionDays: 30, localAuthEnabled: false },
    keys: [
      {
        id: "key-1",
        name: "Desktop app",
        note: "Local client",
        prefix: "sk-mr-8f2c1a",
        createdAt: now - 12 * DAY,
        lastUsedAt: now - 40 * 60_000,
      },
      {
        id: "key-2",
        name: "Support bot",
        note: null,
        prefix: "sk-mr-41d0e7",
        createdAt: now - 3 * DAY,
        lastUsedAt: now - 5 * 60_000,
        privacy: "zdr",
        defaultRoute: "router/cascade",
      },
    ],
    keySecrets: {},
    providerKeys: {},
    runtime: "local",
    authenticated: false,
    catalogUpdatedAt: now - 3 * DAY,
    catalogVersion: "2026.10.18-1",
    providerTests: {},
  };
}

let state: MockState | null = null;

export function getState(): MockState {
  if (state) return state;
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    state = raw ? { ...seedState(), ...(JSON.parse(raw) as Partial<MockState>) } : seedState();
  } catch {
    state = seedState();
  }
  return state;
}

export function saveState(next: MockState): void {
  state = next;
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage pressure; the in-memory state still keeps the console usable.
  }
}

export function resetState(): void {
  state = seedState();
  try {
    window.localStorage.removeItem(STORE_KEY);
  } catch {
    // ignore
  }
}

/* ------------------------------------------------------------------ */
/* Requests                                                            */
/* ------------------------------------------------------------------ */

const PROMPTS = [
  "Explain CORS in two sentences.",
  "Write a TypeScript function that debounces an async call.",
  "Summarize this error: TypeError: cannot read properties of undefined (reading 'map')",
  "What is the difference between a process and a thread?",
  "Draft a polite reply declining a meeting.",
  "Prove that the square root of 2 is irrational.",
  "Refactor this Python loop into a list comprehension.",
  "Give me three naming ideas for a routing library.",
  "Explain the CAP theorem like I am five.",
  "Why does my Postgres query time out under load?",
];

const RESPONSES = [
  "CORS is a browser rule that lets a server declare which origins may read its responses. It protects users by stopping other sites from reading authenticated responses without permission.",
  "Here is a small version:\n\n```ts\nfunction debounce<T extends (...args: never[]) => Promise<unknown>>(fn: T, ms: number) {\n  let timer: ReturnType<typeof setTimeout> | undefined;\n  return (...args: Parameters<T>) => {\n    clearTimeout(timer);\n    timer = setTimeout(() => void fn(...args), ms);\n  };\n}\n```",
  "The error means `map` was called on `undefined`. Check the value before the call, or default it to an empty array.",
  "A process owns memory and resources; a thread is a unit of execution inside a process and shares that memory.",
  "Thanks for the invite. I cannot make this one, but I would like to stay in the loop on the notes.",
  "Suppose √2 = p/q in lowest terms. Then p² = 2q², so p² is even, hence p is even. Writing p = 2k gives q² = 2k², so q is even too — contradicting lowest terms.",
  "`[f(x) for x in items if f(x) is not None]` keeps the same order and evaluates the filter once.",
  "Routewise, Switchboard, Compass.",
  "Imagine a bank with three branches on different networks. In a network split you can have consistency, availability, or partition tolerance — pick two.",
  "The query likely holds a transaction open while waiting on a lock. Check `pg_stat_activity` for idle-in-transaction sessions.",
];

const REQUEST_COUNT = 500;
const REQUESTS: RequestLog[] = [];
{
  const r = mulberry32(99);
  const readyModels = MODELS.filter((m) => m.ready);
  for (let i = 0; i < REQUEST_COUNT; i++) {
    // Denser near now, sparse earlier: a realistic 24h traffic shape.
    const age = Math.pow(r(), 1.6) * DAY;
    const at = now - age;
    const model = readyModels[Math.floor(r() * readyModels.length)]!;
    const endpoints = endpointsForModel(model.id).filter((e) => e.status !== "paused");
    const first = endpoints[Math.floor(r() * endpoints.length)]!;
    const retried = r() > 0.88;
    const failed = !retried && r() > 0.97;
    const promptTokens = Math.round(20 + r() * 900);
    const completionTokens = failed ? 0 : Math.round(20 + r() * 600);
    const costUsd = Number(
      ((promptTokens * first.inputPricePerMTok + completionTokens * first.outputPricePerMTok) / 1_000_000).toFixed(6),
    );

    const attempts: Attempt[] = [];
    let served = first;
    if (retried) {
      const second = endpoints.length > 1 ? endpoints[(endpoints.indexOf(first) + 1) % endpoints.length]! : first;
      attempts.push({
        providerId: first.providerId,
        providerName: first.providerName,
        modelId: model.id,
        outcome: r() > 0.5 ? "error" : "timeout",
        at: at - 900,
        latencyMs: Math.round(300 + r() * 1200),
        reason: r() > 0.5 ? "Provider returned 503" : "No response within 2 s",
      });
      served = second;
      attempts.push({
        providerId: second.providerId,
        providerName: second.providerName,
        modelId: model.id,
        outcome: "success",
        at,
        latencyMs: Math.round(150 + r() * 900),
        reason: null,
      });
    } else {
      attempts.push({
        providerId: first.providerId,
        providerName: first.providerName,
        modelId: model.id,
        outcome: failed ? "error" : "success",
        at,
        latencyMs: failed ? Math.round(200 + r() * 800) : Math.round(120 + r() * 2200),
        reason: failed ? "Upstream rate limit (429)" : null,
      });
    }

    const latencyMs = attempts[attempts.length - 1]!.latencyMs;
    const stored = i % 17 === 0;
    const selectedTier = model.tier;
    const trace: RoutingTrace = {
      id: `trace-${i}`,
      createdAt: at,
      selected: {
        modelId: served.modelId,
        modelName: model.slug,
        tier: selectedTier,
        providerId: served.providerId,
        providerName: served.providerName,
        estimatedCostUsd: costUsd,
        latencyMs: served.latencyMs,
        reason: null,
      },
      fallbacks: retried
        ? [
            {
              modelId: served.modelId,
              modelName: model.slug,
              tier: selectedTier,
              providerId: served.providerId,
              providerName: served.providerName,
              estimatedCostUsd: costUsd,
              latencyMs: served.latencyMs,
              reason: "First attempt failed",
            },
          ]
        : [],
      filtered: [
        {
          modelId: model.id,
          modelName: model.slug,
          tier: selectedTier,
          providerId: "openrouter",
          providerName: "OpenRouter",
          estimatedCostUsd: 0,
          latencyMs: 0,
          reason: "No key set",
        },
      ],
      signals: retried ? ["Fallback after error"] : ["Balanced style"],
      rulesApplied: [],
    };

    REQUESTS.push({
      id: `req_${String(1000 + i)}`,
      at,
      requestedModel: retried ? model.id : "router/rules",
      servedModel: model.id,
      providerId: served.providerId,
      providerName: served.providerName,
      latencyMs,
      promptTokens,
      completionTokens,
      costUsd,
      status: failed ? "error" : "ok",
      retried,
      attempts,
      trace,
      prompt: stored ? PROMPTS[i % PROMPTS.length]! : null,
      response: stored && !failed ? RESPONSES[i % RESPONSES.length]! : null,
    });
  }
  REQUESTS.sort((a, b) => b.at - a.at);
}

export { REQUESTS };

/* ------------------------------------------------------------------ */
/* Trace helper used by /routing/explain and the playground            */
/* ------------------------------------------------------------------ */

export function buildTrace(policy: Policy, input: { prompt: string; hasImage?: boolean; usesTools?: boolean }) {
  const plan = planRouting(policy, input);
  const ready = MODELS.filter((m) => m.ready);
  const chosen: Array<{
    model: Model;
    endpoint: Endpoint;
  }> = [];

  for (const target of plan.targets) {
    const tiers = target.kind === "tier" ? [target.tier] : target.kind === "chain" ? target.tiers : [];
    const pinned = target.kind === "model" ? ready.filter((m) => m.id === target.modelId) : [];
    const pool =
      pinned.length > 0
        ? pinned
        : ready
            .filter((m) => tiers.includes(m.tier))
            .filter((m) => {
              const e = endpointsForModel(m.id)[0];
              return e && (e.status === "ready" || e.status === "degraded");
            })
            .sort((a, b) =>
              policy.preset === "fastest"
                ? (endpointsForModel(a.id)[0]?.latencyMs ?? 9e9) - (endpointsForModel(b.id)[0]?.latencyMs ?? 9e9)
                : policy.preset === "best_quality"
                  ? b.inputPricePerMTok - a.inputPricePerMTok
                  : a.inputPricePerMTok - b.inputPricePerMTok,
            );
    const model = pool[0];
    if (!model) continue;
    const endpoint = endpointsForModel(model.id)[0];
    if (!endpoint) continue;
    if (chosen.some((c) => c.model.id === model.id && c.endpoint.providerId === endpoint.providerId)) continue;
    chosen.push({ model, endpoint });
    if (chosen.length >= 4) break;
  }

  const fallback = chosen[0] ?? {
    model: ready[0]!,
    endpoint: endpointsForModel(ready[0]!.id)[0]!,
  };

  const toCandidate = (c: { model: Model; endpoint: Endpoint }, reason: string | null) => ({
    modelId: c.model.id,
    modelName: c.model.slug,
    tier: c.model.tier,
    providerId: c.endpoint.providerId,
    providerName: c.endpoint.providerName,
    estimatedCostUsd: Number(
      ((400 * c.endpoint.inputPricePerMTok + 250 * c.endpoint.outputPricePerMTok) / 1_000_000).toFixed(6),
    ),
    latencyMs: c.endpoint.latencyMs,
    reason,
  });

  const filtered = ready
    .filter((m) => !chosen.some((c) => c.model.id === m.id))
    .slice(0, 6)
    .map((m) => {
      const e = endpointsForModel(m.id)[0]!;
      return {
        modelId: m.id,
        modelName: m.slug,
        tier: m.tier,
        providerId: e.providerId,
        providerName: e.providerName,
        estimatedCostUsd: Number(
          ((400 * e.inputPricePerMTok + 250 * e.outputPricePerMTok) / 1_000_000).toFixed(6),
        ),
        latencyMs: e.latencyMs,
        reason: plan.rulesApplied.length > 0 ? "Did not match the active rules" : "Lower priority for this style",
      };
    });

  return {
    id: `trace-${Date.now()}`,
    createdAt: Date.now(),
    selected: toCandidate(chosen[0] ?? fallback, null),
    fallbacks: chosen.slice(1).map((c, i) => toCandidate(c, i === 0 ? "Next in the fallback order" : "Spare capacity")),
    filtered,
    signals: plan.signals.length > 0 ? plan.signals : ["No special signals"],
    rulesApplied: plan.rulesApplied,
  } satisfies RoutingTrace;
}
