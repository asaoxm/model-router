/**
 * Runtime-specific wiring. This is the only backend module that reads
 * process.env or the filesystem; the portable packages receive everything as
 * arguments.
 *
 * Benchmark storage is SQLite locally (so a restart keeps runs and items) and
 * in-memory on the Worker until a D1 binding is configured. The catalog
 * snapshot is loaded once at startup and validated; routing never re-parses
 * JSON per request.
 */
import type { Hono } from "hono";
import { systemClock, type Clock } from "./core/clock";
import { GatewayError } from "./core/errors";
import { loadConfig, type Config } from "./config/config";
import { MemoryAdminStore } from "./gateway/admin-store";
import { refreshPreferences } from "./gateway/labels-api";
import { refreshWinnerRules } from "./gateway/winner-rules-api";
import { createDriftRunner } from "./bench/drift-runner";
import { picoFromUsd } from "./core/money";

/** How often the local gateway looks for due drift re-runs. */
const DRIFT_TICK_MS = 5 * 60 * 1000;
/** How often to see whether the daily check for new models is due, and how soon a failed one is tried again. */
const WATCH_TICK_MS = 60 * 60 * 1000;
import { createApp, type AppDeps, type CatalogStatus } from "./gateway/app";
import type { AuthDeps } from "./auth/routes";
import type { AuthStore } from "./auth/store";
import type { GuideStore } from "./guide/store";
import type { CatalogWatch } from "./catalog/watch/watcher";
import type { ScoreTables } from "./catalog/watch/epoch";
import { listProviderModels } from "./gateway/provider-probe";
import { MemoryAuthStore } from "./auth/store";
import { AuthService } from "./auth/service";
import { assertTokenConfig, type TokenConfig } from "./auth/tokens";
import { assertDemoStartupSafe, readDemoStatus, type DemoStatus } from "./auth/demo";
import { hashPassword, MIN_ACCEPTED_ITERATIONS, MIN_WORKER_ITERATIONS } from "./auth/password";
import type { RoutingDeps } from "./gateway/catalog-api";
import type { PriceLookup, TokenPricing } from "./core/money";
import { pinnedEndpoint } from "./catalog/pinned";
import { MemoryBenchStore } from "./bench/core/memory";
import type { ClaimOptions, ItemFilter, ItemResult, BenchStore } from "./bench/core/storage";
import type { BenchItem, BenchRun, BenchSuite, BenchTask } from "./bench/core/schemas";
import { BenchEngine, type EngineVersions } from "./bench/engine/engine";
import { createGatewayBenchExecutor } from "./bench/executor";
import { createJudgeRunner, createPairwiseJudge } from "./bench/judge";
import { createScheduler, type QueueBinding, type Scheduler } from "./bench/scheduler";
import { resolveEnergyTable } from "./bench/stats/energy";
import { builtinSuite } from "./bench/sources/builtin";
import { indexSnapshot, loadCatalogIndex, parseCatalogSnapshot } from "./catalog/load";
import { discoverLocalOllama, OLLAMA_PROVIDER_ID, withLocalOllama } from "./catalog/ollama-local";
import { WORKERS_AI_ACCOUNT } from "./catalog/workers-ai";
import { checkedAsset, readWorkerAsset, WORKER_CATALOG_ASSETS, type WorkerAssets } from "./catalog/worker-assets";
import type { CatalogIndex } from "./catalog/index";
import { defaultPolicy, loadPolicy } from "./router/policy";
import { ProfileIndex } from "./research/index";
import { createRanker, parseRouterModel } from "./router/learned/ranker";
import type { RouterModelArtifact } from "./router/learned/ranker";
import type { ProfileIndexData } from "./research/types";
import type { CatalogSnapshot } from "./catalog/schema";
import type { ValueArtifact } from "./router/value/predict";
import type { ProviderKeyStore } from "./gateway/provider-keys";
import { createValueRouter, parseValueArtifact } from "./router/value/rank";
import { MemoryEndpointStatsStore } from "./router/stats";
import { createOllamaEditorCatalog, createOllamaPromptOptimizer, createOllamaPromptRepairer } from "./adapters/ollama-optimizer";
import { LOCAL_PROMPT_TEST_LIMITS } from "../src/lib/api/schemas";

const GATEWAY_VERSION = "0.1.0-server";

interface Runtime {
  app: Hono;
  bench: BenchStore;
  engine: BenchEngine;
  scheduler: Scheduler;
  ready: Promise<void>;
}

const globalCache = globalThis as typeof globalThis & { __modelrouterRuntime?: Runtime };

export function getRuntime(env?: Record<string, unknown>): Runtime {
  if (globalCache.__modelrouterRuntime) return globalCache.__modelrouterRuntime;

  const config = loadConfig({ env: process.env as Record<string, string | undefined> });
  const clock = systemClock;
  // Opening SQLite is async and Node-only, so the store is a narrow facade that
  // resolves before `ready`. Worker bundles never import `node:sqlite`.
  const bench = new LazyBenchStore(openBenchStore(config.runtime, env));
  // Request history lives in the bench SQL store: durable on SQLite and D1.
  const admin = new MemoryAdminStore(clock, bench);
  const versions: EngineVersions = {
    catalogVersion: "none",
    gatewayVersion: GATEWAY_VERSION,
    policyVersion: null,
  };
  const catalogStatus: CatalogStatus = { version: "none", size: 0, updatedAt: 0, loaded: false };
  const stats = new MemoryEndpointStatsStore();
  const routing: RoutingDeps = {
    catalog: null,
    policy: defaultPolicy(),
    configuredProviders: new Set<string>(),
    localProvidersDown: new Set<string>(),
    stats,
  };

  const providerKeyFor = (providerId: string): string | null => {
    const provider = routing.catalog?.getProvider(providerId);
    if (!provider?.auth.envVar) return null;
    const supplied = env?.[provider.auth.envVar];
    // `||`: an empty variable counts as unset, as it does when providers are listed.
    return (typeof supplied === "string" ? supplied : process.env[provider.auth.envVar]) || savedKeys.current?.get(providerId) || null;
  };
  const guide: { store: GuideStore | null } = { store: null };
  const watch: { current: CatalogWatch | null } = { current: null };
  const savedKeys: { current: ProviderKeyStore | null } = { current: null };
  const providerKeys: ProviderKeyStore | undefined = config.runtime === "local" ? {
    get: (providerId) => savedKeys.current?.get(providerId) ?? null,
    async save(providerId, key) {
      if (!savedKeys.current) throw new GatewayError("not_configured", "The provider key file could not be opened. See the gateway log.", 503);
      await savedKeys.current.save(providerId, key);
    },
  } : undefined;

  const benchExecutor = createGatewayBenchExecutor({
    routing,
    clock,
    keyFor: providerKeyFor,
  });

  // The grader is just another model call through the same plan/execute path,
  // so judge cost and provider behaviour are identical to a benchmark item.
  const judgeExecute = async (input: {
    model: string;
    messages: Parameters<typeof benchExecutor.execute>[0]["messages"];
    maxTokens: number;
    temperature: number;
    reserveSpend?: Parameters<typeof benchExecutor.execute>[0]["reserveSpend"];
  }) => {
    const result = await benchExecutor.execute({
      benchItemId: `judge:${input.model}`,
      candidate: { kind: "model", modelId: input.model },
      messages: input.messages,
      maxTokens: input.maxTokens,
      temperature: input.temperature,
      pinProvider: false,
      repeatIdx: 0,
      reserveSpend: input.reserveSpend,
      // A grader must return its verdict; a local thinking model could spend the whole budget first.
      disableLocalThinking: true,
    });
    return {
      output: result.output,
      costPico: result.costPico,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
      ...(result.error ? { error: result.error } : {}),
    };
  };

  const engine = new BenchEngine({
    store: bench,
    clock,
    executor: benchExecutor,
    versions,
    // Bound four possible upstream attempts per call, including grader retries.
    stepItems: config.runtime === "worker" ? Math.min(4, config.bench.stepItems) : config.bench.stepItems,
    ...(config.runtime === "worker" ? { pairwiseJudgeTasks: 3 } : {}),
    outputLimitBytes: config.bench.outputLimitBytes,
    energyTable: resolveEnergyTable(config.bench.energy),
    sizeClassForModel: (modelId) => routing.catalog?.getModel(modelId)?.sizeClass,
    judge: createJudgeRunner({ clock, execute: judgeExecute }),
    pairwiseJudge: createPairwiseJudge({ clock, execute: judgeExecute }),
  });

  const pricing: PriceLookup = (modelId, providerId) => {
    const endpoint = providerId
      ? pinnedEndpoint(routing.catalog?.getEndpoints(modelId) ?? [], providerId)
      : routing.catalog?.cheapestEndpoint(modelId);
    return endpoint
      ? {
          promptPico: endpoint.pricing.promptPico,
          completionPico: endpoint.pricing.completionPico,
          ...(endpoint.pricing.requestPico !== undefined ? { requestPico: endpoint.pricing.requestPico } : {}),
        }
      : null;
  };

  const auth: AuthDeps = {
    service: null,
    demo: readDemoStatus(process.env as Record<string, string | undefined>),
    clock,
  };

  // The console drives runs locally; on Workers a Queues producer binding lets
  // `/start` hand the run to the queue consumer instead. Only Workers are probed:
  // locally there is no binding and no request context to resolve one from.
  const dispatch: AppDeps["dispatch"] = {
    mode: async () => (config.runtime === "worker" && (queueBindingFrom(env) ?? await workerQueueBinding()) ? "queue" : "client"),
    enqueue: async (runId) => {
      const queue = queueBindingFrom(env) ?? await workerQueueBinding();
      if (!queue) throw new Error("The benchmark queue binding is missing.");
      await queue.send({ runId });
    },
  };

  // Scheduled drift re-runs need a long-lived process: the local gateway only (decision 0035).
  const driftRunner = config.runtime === "local"
    ? createDriftRunner({
      store: bench,
      engine,
      clock,
      dailyBudgetPico: picoFromUsd(config.probes.dailyBudgetUsd),
      log: (line) => console.log(line),
    })
    : undefined;

  const app = createApp({
    config,
    admin,
    dispatch,
    ...(driftRunner ? { driftRunner } : {}),
    bench,
    engine,
    clock,
    versions,
    catalog: catalogStatus,
    routing,
    optimizePrompt: config.runtime === "local" ? localPromptOptimizer() : undefined,
    repairPrompt: config.runtime === "local" ? localPromptRepairer() : undefined,
    promptEditors: config.runtime === "local" ? localEditorCatalog() : undefined,
    // No subrequest limit on Node: larger tests. The Worker keeps the small default.
    promptTestLimits: config.runtime === "local" ? LOCAL_PROMPT_TEST_LIMITS : undefined,
    promptTestExecutor: benchExecutor,
    pricing,
    inlineFinalize: config.runtime !== "worker",
    hfToken: config.bench.hfToken,
    auth,
    guide,
    watch,
    providerKeyFor,
    ...(providerKeys ? { providerKeys } : {}),
  });

  const scheduler = createScheduler({
    engine,
    runtime: config.runtime,
    queue: queueBindingFrom(env),
    onError: (runId, error) => console.error(`[bench] run ${runId} stopped: ${(error as Error).message}`),
  });

  // Winner rules go in front of the policy, so they wait for it to load.
  const ready = initialize({ savedKeys, guide, watch, providerKeyFor, routing, catalogStatus, versions, bench, auth, config, clock, env })
    .then(() => refreshWinnerRules(bench, routing)
      .catch((error: unknown) => console.error(`[routing] could not apply benchmark winner rules: ${(error as Error).message}`)));
  if (driftRunner && config.probes.enabled && config.probes.dailyBudgetUsd > 0) {
    const tick = () => void driftRunner.tick().catch((error: unknown) => console.error(`[drift] ${(error as Error).message}`));
    void ready.then(tick);
    setInterval(tick, DRIFT_TICK_MS).unref?.();
  }
  if (config.runtime === "local") {
    const tick = () => void (async () => { if (await watch.current?.due()) await watch.current?.check(); })()
      .catch((error: unknown) => console.error(`[new models] ${(error as Error).message}`));
    // Not in the first minute: starting is busy enough.
    void ready.then(() => { setTimeout(tick, 60_000).unref?.(); setInterval(tick, WATCH_TICK_MS).unref?.(); });
  }
  const runtime: Runtime = { app, bench, engine, scheduler, ready };
  globalCache.__modelrouterRuntime = runtime;
  return runtime;
}

export function getApp(): Hono {
  return getRuntime().app;
}

function localPromptOptimizer() {
  try {
    return createOllamaPromptOptimizer({ baseUrl: process.env.PROMPT_OPTIMIZER_OLLAMA_URL });
  } catch {
    console.warn("[prompt optimizer] PROMPT_OPTIMIZER_OLLAMA_URL must be a local loopback HTTP origin.");
    return undefined;
  }
}

function localEditorCatalog() {
  try {
    return createOllamaEditorCatalog({ baseUrl: process.env.PROMPT_OPTIMIZER_OLLAMA_URL });
  } catch {
    return undefined;
  }
}

function localPromptRepairer() {
  try {
    return createOllamaPromptRepairer({ baseUrl: process.env.PROMPT_OPTIMIZER_OLLAMA_URL });
  } catch {
    return undefined;
  }
}

async function initialize(input: {
  watch: { current: CatalogWatch | null };
  providerKeyFor(providerId: string): string | null;
  guide: { store: GuideStore | null };
  savedKeys: { current: ProviderKeyStore | null };
  routing: RoutingDeps;
  catalogStatus: CatalogStatus;
  versions: EngineVersions;
  bench: LazyBenchStore;
  auth: AuthDeps;
  config: Config;
  clock: Clock;
  env?: Record<string, unknown>;
}): Promise<void> {
  const processEnv = process.env as Record<string, string | undefined>;
  const workerEnv =
    input.config.runtime === "worker"
      ? (input.env ?? await workerBindings().catch(() => undefined))
      : input.env;
  const effectiveEnv = mergeStringEnv(processEnv, workerEnv);
  if (input.config.runtime === "worker") {
    try {
      Object.assign(input.config, loadConfig({ env: effectiveEnv }));
    } catch (error) {
      console.error(`[config] failed to apply worker environment: ${(error as Error).message}`);
    }
  }

  await initializeAuth({ auth: input.auth, config: input.config, clock: input.clock, env: effectiveEnv, workerEnv });
  // Saving needs an account, so there is nothing to open without sign-in.
  if (input.config.runtime === "local" && input.auth.service) {
    input.guide.store = await openGuideStore().catch((error: unknown) => {
      console.error(`[guide] tasks cannot be saved: ${(error as Error).message}`);
      return null;
    });
  }
  await input.bench.ready;
  await seedBuiltinSuite(input.bench);
  await refreshPreferences(input.bench, input.routing).catch((error: unknown) => {
    console.error(`[labels] could not load preference labels: ${(error as Error).message}`);
  });

  if (input.config.runtime === "worker") {
    try {
      const env = workerEnv;
      const assets = env?.ASSETS as WorkerAssets | undefined;
      if (!assets) throw new Error("The ASSETS binding is missing. Run the Worker build before starting Wrangler.");
      const override = env?.MODELROUTER_CATALOG_ASSET ?? process.env.MODELROUTER_CATALOG_ASSET;
      const custom = typeof override === "string" && override.length > 0;
      const [snapshot, research, ranker, value] = await Promise.all([
        readWorkerAsset(assets, custom ? override : WORKER_CATALOG_ASSETS.snapshot),
        custom ? undefined : readWorkerAsset(assets, WORKER_CATALOG_ASSETS.research),
        custom ? undefined : readWorkerAsset(assets, WORKER_CATALOG_ASSETS.ranker),
        custom ? undefined : readWorkerAsset(assets, WORKER_CATALOG_ASSETS.value),
      ]);
      const account = env?.[WORKERS_AI_ACCOUNT] ?? process.env[WORKERS_AI_ACCOUNT];
      const accountId = typeof account === "string" && account ? account : undefined;
      const checked = checkedAsset<CatalogSnapshot>(snapshot);
      const catalog = checked ? indexSnapshot(checked, accountId) : loadCatalogIndex(snapshot, undefined, accountId);
      setRuntimeCatalog(input, catalog);
      for (const provider of catalog.listProviders()) {
        if (provider.kind === "local") input.routing.localProvidersDown?.add(provider.id);
        else if (provider.auth.envVar && (env?.[provider.auth.envVar] || process.env[provider.auth.envVar])) {
          input.routing.configuredProviders.add(provider.id);
        }
      }
      if (research) {
        const data = checkedAsset<ProfileIndexData>(research);
        input.routing.research = data ? ProfileIndex.fromData(data) : ProfileIndex.parse(research);
      }
      if (ranker) input.routing.ranker = createRanker(checkedAsset<RouterModelArtifact>(ranker) ?? parseRouterModel(ranker));
      if (value) input.routing.value = createValueRouter(checkedAsset<ValueArtifact>(value) ?? parseValueArtifact(value));
      if (typeof env?.MODELROUTER_POLICY_YAML === "string") input.routing.policy = loadPolicy(env.MODELROUTER_POLICY_YAML);
      console.log(`[catalog] Worker catalog loaded with ${catalog.counts.models} models.`);
    } catch (error) {
      console.error(`[catalog] Worker catalog failed to load: ${(error as Error).message}`);
    }
    return;
  }

  try {
    const fs = await import("node:fs");
    const path = await import("node:path");      const configuredPaths = {
        catalog: process.env.CATALOG_PATH ?? path.resolve(process.cwd(), "catalog/snapshot.json"),
        overlay: process.env.ROUTING_RESEARCH_PATH ?? (process.env.CATALOG_PATH ? null : path.resolve(process.cwd(), "catalog/research/routing-catalog.json")),
        policy: process.env.ROUTING_CONFIG_PATH ?? path.resolve(process.cwd(), "routing.config.yaml"),
        research: process.env.RESEARCH_INDEX_PATH ?? path.resolve(process.cwd(), "catalog/research/index.json"),
        ranker: process.env.ROUTER_MODEL_PATH ?? path.resolve(process.cwd(), "catalog/research/router-model.json"),
        value: process.env.ROUTER_VALUE_PATH ?? path.resolve(process.cwd(), "catalog/research/router-value.v1.json"),
      };

    // Paths come from env, so Turbopack cannot trace them. The snapshot is
    // included explicitly through `outputFileTracingIncludes` in next.config.ts.
    if (fs.existsSync(/* turbopackIgnore: true */ configuredPaths.catalog)) {
      const snapshotText = fs.readFileSync(/* turbopackIgnore: true */ configuredPaths.catalog, "utf8");
      const overlay = configuredPaths.overlay;
      const baseSnapshot = parseCatalogSnapshot(snapshotText);
      // LOCAL_DISCOVERY=off keeps the catalog to the snapshot: hermetic test runs
      // must not pick up models from whatever runtimes this machine has.
      const localDiscovery = process.env.LOCAL_DISCOVERY !== "off";
      const ollamaTags = localDiscovery ? await discoverLocalOllama() : [];
      const overlayText = overlay && fs.existsSync(/* turbopackIgnore: true */ overlay) ? fs.readFileSync(/* turbopackIgnore: true */ overlay, "utf8") : undefined;
      const index = (snapshot: CatalogSnapshot) => loadCatalogIndex(JSON.stringify(withLocalOllama(snapshot, ollamaTags, new Date().toISOString())), overlayText, process.env[WORKERS_AI_ACCOUNT]);
      const shippedValue = readValueArtifact(fs, configuredPaths.value);
      const start = watchesCatalog(localDiscovery) ? await openCatalogWatch(input, baseSnapshot, index, shippedValue) : null;
      const catalog = index(start?.snapshot ?? baseSnapshot);
      setRuntimeCatalog(input, catalog);
      const localMtime = [
        configuredPaths.catalog,
        path.resolve(/* turbopackIgnore: true */ process.cwd(), "next.config.ts"),
        path.resolve(/* turbopackIgnore: true */ process.cwd(), "wrangler.jsonc"),
      ].reduce((latest, candidate) => {
        try {
          return Math.max(latest, Math.round(fs.statSync(/* turbopackIgnore: true */ candidate).mtimeMs));
        } catch {
          return latest;
        }
      }, catalog.generatedAt);
      input.catalogStatus.updatedAt = localMtime;

      // A local provider is available only if its runtime answers. Otherwise a
      // zero-key plan would route to a process that is not running.
      const local = localDiscovery
        ? await discoverLocalProviders(catalog, new Set(ollamaTags.length ? [OLLAMA_PROVIDER_ID] : []))
        : { up: new Set<string>(), down: new Set(catalog.listProviders().filter((p) => p.kind === "local").map((p) => p.id)) };
      input.savedKeys.current = await openProviderKeys();
      for (const provider of catalog.listProviders()) {
        if (provider.kind === "local") {
          if (local.up.has(provider.id)) input.routing.configuredProviders.add(provider.id);
          else input.routing.localProvidersDown?.add(provider.id);
        } else if (provider.auth.envVar && (process.env[provider.auth.envVar] || input.savedKeys.current?.get(provider.id))) {
          input.routing.configuredProviders.add(provider.id);
        }
      }
      console.log(`[catalog] ${local.up.size} local runtime(s) detected, ${local.down.size} not detected`);
      if (ollamaTags.length) console.log(`[catalog] discovered ${ollamaTags.length} local Ollama model(s)`);

      if (fs.existsSync(/* turbopackIgnore: true */ configuredPaths.policy)) {
        try {
          input.routing.policy = loadPolicy(
            fs.readFileSync(/* turbopackIgnore: true */ configuredPaths.policy, "utf8"),
          );
        } catch (error) {
          // Never fall back silently: keep the default and say why in the log.
          console.error(`[catalog] ${configuredPaths.policy} was rejected: ${(error as Error).message}. Using the default policy.`);
        }
      }

      // Research is optional: without it the router stays on the deterministic
      // rules, and the trace says so.
      if (fs.existsSync(/* turbopackIgnore: true */ configuredPaths.research)) {
        try {
          input.routing.research = ProfileIndex.parse(
            fs.readFileSync(/* turbopackIgnore: true */ configuredPaths.research, "utf8"),
          );
          console.log(
            `[research] ${input.routing.research.counts.models} models, ${input.routing.research.counts.measured} measured, version ${input.routing.research.version}`,
          );
        } catch (error) {
          console.error(`[research] index rejected: ${(error as Error).message}. Routing stays rules-based.`);
        }
      }

      if (shippedValue) {
        input.routing.value = createValueRouter(withScores(shippedValue, start?.scores ?? null));
        console.log(`[router] Smart ranks by predicted value (${shippedValue.version}, ${shippedValue.generatedAt})`);
      }

      if (fs.existsSync(/* turbopackIgnore: true */ configuredPaths.ranker)) {
        try {
          const ranker = createRanker(
            parseRouterModel(fs.readFileSync(/* turbopackIgnore: true */ configuredPaths.ranker, "utf8")),
          );
          input.routing.ranker = ranker;
          console.log(
            `[router] learned ranker ${ranker.version} (pairwise accuracy ${ranker.metrics.pairwiseAccuracy})`,
          );
        } catch (error) {
          console.error(`[router] model rejected: ${(error as Error).message}. Routing stays rules-based.`);
        }
      }

      console.log(
        `[catalog] ${catalog.counts.models} models, ${catalog.counts.endpoints} endpoints, ${input.routing.configuredProviders.size} configured providers`,
      );
    } else {
      console.warn(`[catalog] no snapshot at ${configuredPaths.catalog}; run \`npm run catalog:sync\`.`);
    }
  } catch (error) {
    console.error(`[catalog] failed to load: ${(error as Error).message}`);
  }
}

/** `PROVIDER_KEYS_PATH` moves the file. A run without a disk store keeps keys in memory only. */
async function openProviderKeys(): Promise<ProviderKeyStore | null> {
  if (process.env.BENCH_DB_PATH === "memory" && !process.env.PROVIDER_KEYS_PATH) {
    const keys = new Map<string, string>();
    return { get: (id) => keys.get(id) ?? null, save: async (id, key) => void keys.set(id, key) };
  }
  try {
    const path = await import("node:path");
    const { openProviderKeyFile } = await import("./gateway/local/provider-key-file");
    return openProviderKeyFile(process.env.PROVIDER_KEYS_PATH ?? path.resolve(process.cwd(), "data/provider-keys.json"));
  } catch (error) {
    console.error(`[providers] ${(error as Error).message}`);
    return null;
  }
}

function readValueArtifact(fs: typeof import("node:fs"), path: string): ValueArtifact | null {
  if (!fs.existsSync(/* turbopackIgnore: true */ path)) return null;
  try {
    return parseValueArtifact(fs.readFileSync(/* turbopackIgnore: true */ path, "utf8"));
  } catch (error) {
    console.error(`[router] value artifact rejected: ${(error as Error).message}. Smart uses its catalog rules.`);
    return null;
  }
}

/** Off for a catalog of one's own, and for test runs, which must not reach the internet. */
const watchesCatalog = (localDiscovery: boolean) => localDiscovery && process.env.CATALOG_WATCH !== "off" && !process.env.CATALOG_PATH && process.env.NODE_ENV !== "test";

/** Newer published scores in a trained artifact. What it learned about prompts stays. */
const withScores = (artifact: ValueArtifact, scores: ScoreTables | null): ValueArtifact =>
  scores ? { ...artifact, ability: { ...artifact.ability, index: scores.index, families: scores.families, released: scores.released } } : artifact;

/** Starts the check for new models and returns the list to begin with: the collected one if it is newer than ours. */
async function openCatalogWatch(
  input: Parameters<typeof initialize>[0], shipped: CatalogSnapshot, index: (snapshot: CatalogSnapshot) => CatalogIndex, artifact: ValueArtifact | null,
): Promise<{ snapshot: CatalogSnapshot; scores: ScoreTables | null } | null> {
  try {
    const [{ CatalogWatch }, { openWatchFiles }, { readEpochArchive }, { createDownload }, { createOllamaSizeReader }, { usualSuggestions }, path] = await Promise.all([
      import("./catalog/watch/watcher"), import("./catalog/local/watch-files"), import("./catalog/local/zip"), import("./catalog/watch/sources"),
      import("./adapters/ollama-size-reader"), import("./catalog/watch/suggestions"), import("node:path"),
    ]);
    const { routing, clock } = input;
    const log = (line: string) => console.log(`[new models] ${line}`);
    const watch = new CatalogWatch({
      clock, log, readEpochArchive,
      store: openWatchFiles(process.env.CATALOG_WATCH_DIR || path.resolve(process.cwd(), "data/catalog"), log),
      download: createDownload(),
      readSize: createOllamaSizeReader({ baseUrl: process.env.PROMPT_OPTIMIZER_OLLAMA_URL }),
      listProvider: (provider) => listProviderModels(provider, input.providerKeyFor(provider.id)),
      configured: () => routing.configuredProviders,
      hasSecret: (name) => Boolean(process.env[name]),
      shippedScores: artifact?.ability ?? null,
      prepare: (snapshot, scores) => ({ catalog: index(snapshot), value: artifact ? createValueRouter(withScores(artifact, scores)) : null }),
      current: () => routing.catalog ? { catalog: routing.catalog, value: routing.value ?? null } : null,
      use({ catalog, value }) {
        setRuntimeCatalog(input, catalog);
        routing.value = value;
        // An approved new provider may use a key that is already here.
        for (const { id, kind } of catalog.listProviders()) if (kind !== "local" && input.providerKeyFor(id)) routing.configuredProviders.add(id);
      },
      suggestions: ({ catalog, value }) => usualSuggestions({ ...routing, catalog, value }, clock),
    }, shipped);
    const start = await watch.start();
    input.watch.current = watch;
    return start;
  } catch (error) {
    console.error(`[new models] the check could not start: ${(error as Error).message}`);
    return null;
  }
}

function setRuntimeCatalog(input: { routing: RoutingDeps; catalogStatus: CatalogStatus; versions: EngineVersions }, catalog: CatalogIndex): void {
  input.routing.catalog = catalog;
  input.catalogStatus.version = catalog.version;
  input.catalogStatus.size = catalog.counts.models;
  input.catalogStatus.updatedAt = catalog.generatedAt;
  input.catalogStatus.loaded = true;
  input.versions.catalogVersion = catalog.version;
}

async function workerBindings(): Promise<Record<string, unknown> | undefined> {
  const specifier = "@opennextjs/cloudflare";
  const mod = (await import(/* webpackIgnore: true */ /* @vite-ignore */ specifier)) as {
    getCloudflareContext?: (options: { async: boolean }) => Promise<{ env?: Record<string, unknown> }>;
  };
  return (await mod.getCloudflareContext?.({ async: true }))?.env;
}

/** Short, parallel probe of every local provider's model list, except those that have already answered. */
async function discoverLocalProviders(
  catalog: CatalogIndex,
  answered: ReadonlySet<string>,
  timeoutMs = 300,
): Promise<{ up: Set<string>; down: Set<string> }> {
  const up = new Set<string>(answered);
  const down = new Set<string>();
  const locals = catalog.listProviders().filter((provider) => provider.kind === "local" && !answered.has(provider.id));

  await Promise.all(
    locals.map(async (provider) => {
      try {
        const discoveryPath = provider.id === "ollama" ? "/api/tags" : "/models";
        const origin = provider.id === "ollama" ? "http://127.0.0.1:11434" : provider.baseUrl.replace(/\/$/, "");
        const response = await fetch(`${origin}${discoveryPath}`, {
          signal: AbortSignal.timeout(timeoutMs),
        });
        (response.ok ? up : down).add(provider.id);
      } catch {
        down.add(provider.id);
      }
    }),
  );

  return { up, down };
}

/**
 * The Worker's Queues producer binding, resolved once per isolate. A local
 * runtime never calls this: `getCloudflareContext` has nothing to resolve.
 */
let workerQueueCache: Promise<QueueBinding | null> | null = null;
function workerQueueBinding(): Promise<QueueBinding | null> {
  workerQueueCache ??= (async () => {
    try {
      const specifier = "@opennextjs/cloudflare";
      const mod = (await import(/* webpackIgnore: true */ /* @vite-ignore */ specifier)) as {
        getCloudflareContext?: (options: { async: boolean }) => Promise<{ env?: Record<string, unknown> }>;
      };
      const context = await mod.getCloudflareContext?.({ async: true });
      return queueBindingFrom(context?.env ?? undefined);
    } catch {
      return null;
    }
  })();
  return workerQueueCache;
}

/** The Queues producer binding, when the runtime was given one. */
function queueBindingFrom(env: Record<string, unknown> | undefined): QueueBinding | null {
  const binding = env?.BENCH_QUEUE;
  if (!binding || typeof (binding as { send?: unknown }).send !== "function") return null;
  return binding as QueueBinding;
}

/**
 * Local installs keep benchmark runs in SQLite, so a server restart resumes
 * them instead of losing every item. `BENCH_DB_PATH=memory` opts out. On
 * Workers the same SQL store runs over the D1 binding when one is configured;
 * without it the Worker keeps the memory store.
 */
async function openGuideStore(): Promise<GuideStore> {
  const path = await import("node:path");
  const dbPath = process.env.GUIDE_DB_PATH || path.resolve(process.cwd(), "data/guide.db");
  const { openSqliteGuideStore } = await import("./guide/local/sqlite");
  const store = openSqliteGuideStore(dbPath);
  await store.migrate();
  console.log(`[guide] saved tasks at ${dbPath}`);
  return store;
}

async function openBenchStore(runtime: Config["runtime"], env?: Record<string, unknown>): Promise<BenchStore> {
  const configured = process.env.BENCH_DB_PATH;
  if (runtime === "worker") {
    const d1 = await workerD1Binding(env);
    if (d1) {
      const { openD1BenchStore } = await import("./bench/core/d1");
      const store = openD1BenchStore(d1);
      await store.migrate();
      console.log("[bench] D1 store at binding DB");
      return store;
    }
    return new MemoryBenchStore();
  }
  if (configured === "memory") return new MemoryBenchStore();

  const path = await import("node:path");
  const dbPath = configured || path.resolve(process.cwd(), "data/bench.db");
  const { openSqliteBenchStore } = await import("./bench/core/local/sqlite");
  const store = openSqliteBenchStore(dbPath);
  await store.migrate();
  console.log(`[bench] SQLite store at ${dbPath}`);
  return store;
}

/**
 * Resolve the Worker's D1 binding without importing Cloudflare-only modules on
 * the Node path. The specifier is indirect so a local build never follows it.
 */
async function workerD1Binding(env?: Record<string, unknown>): Promise<import("./bench/core/d1").D1Like | null> {
  // A queue invocation passes its `env` in; a fetch route has no env argument and
  // resolves the same binding through the adapter's request context.
  const injected = env?.DB as import("./bench/core/d1").D1Like | undefined;
  if (injected) return injected;
  try {
    const specifier = "@opennextjs/cloudflare";
    const mod = (await import(/* webpackIgnore: true */ /* @vite-ignore */ specifier)) as {
      getCloudflareContext?: (options: { async: boolean }) => Promise<{ env?: Record<string, unknown> }>;
    };
    const context = await mod.getCloudflareContext?.({ async: true });
    const db = context?.env?.DB as import("./bench/core/d1").D1Like | undefined;
    return db ?? null;
  } catch {
    return null;
  }
}

/**
 * Sign-in needs three things: a store, a signing secret and a pepper. If any is
 * missing the app keeps running with the legacy token path, and says so once.
 * `ready` resolves only after the store is migrated, so no request can race it.
 */
async function initializeAuth(input: {
  auth: AuthDeps;
  config: Config;
  clock: Clock;
  env: Record<string, string | undefined>;
  workerEnv?: Record<string, unknown>;
}): Promise<void> {
  const { jwtSecret, passwordPepper } = input.config.auth;
  const minIterations = input.config.runtime === "worker" ? MIN_WORKER_ITERATIONS : MIN_ACCEPTED_ITERATIONS;

  let demo: DemoStatus;
  try {
    demo = assertDemoStartupSafe(input.env);
  } catch (error) {
    console.error(`[auth] ${(error as Error).message} Demo mode stays off.`);
    demo = { enabled: false, reason: "off" } as const;
  }
  input.auth.demo = demo;

  if (!jwtSecret || !passwordPepper) {
    if (jwtSecret && !passwordPepper) {
      console.warn("[auth] JWT_SECRET is set but PASSWORD_PEPPER is not; sign-in stays disabled.");
    }
    return;
  }

  try {
    const { store, migrate } = await openAuthStore(input.config.runtime, input.workerEnv, input.env);
    await migrate();

    const tokens: TokenConfig = {
      secret: jwtSecret,
      previousSecret: input.config.auth.jwtSecretPrevious,
      issuer: input.config.auth.jwtIssuer,
      audience: input.config.auth.jwtAudience,
      kid: input.config.auth.jwtKid,
      accessTtlSeconds: input.config.auth.accessTtlSeconds,
      nowSeconds: () => Math.floor(input.clock.now() / 1_000),
    };
    assertTokenConfig(tokens);

    input.auth.service = new AuthService({
      store,
      tokens,
      pepper: passwordPepper,
      iterations: input.config.auth.passwordIterations,
      minIterations,
      now: () => input.clock.now(),
      refreshTtlMs: input.config.auth.refreshTtlDays * 24 * 60 * 60 * 1_000,
    });
    console.log(`[auth] sign-in enabled (${input.config.auth.passwordIterations} PBKDF2 iterations)`);

    if (demo.enabled) {
      console.warn(`[auth] ${demo.warning}`);
      await seedDemoUser({
        auth: input.auth,
        store,
        demo,
        config: input.config,
        clock: input.clock,
        pepper: passwordPepper,
        minIterations,
      });
    }
  } catch (error) {
    console.error(`[auth] sign-in disabled: ${(error as Error).message}`);
    input.auth.service = null;
  }
}

/**
 * Local installs get SQLite so accounts survive a restart. Workers use D1 when
 * the `DB` binding is configured and fall back to memory only when unbound.
 */
async function openAuthStore(
  runtime: Config["runtime"],
  workerEnv?: Record<string, unknown>,
  env?: Record<string, string | undefined>,
): Promise<{ store: AuthStore; migrate: () => Promise<void> }> {
  const configured = env?.AUTH_DB_PATH ?? process.env.AUTH_DB_PATH;
  if (runtime === "worker") {
    const d1 = await workerD1Binding(workerEnv);
    if (d1) {
      const { openD1AuthStore } = await import("./auth/d1");
      const store = openD1AuthStore(d1);
      console.log("[auth] D1 store at binding DB");
      return { store, migrate: () => store.migrate() };
    }
    return { store: new MemoryAuthStore(), migrate: async () => {} };
  }
  if (configured === "memory") {
    return { store: new MemoryAuthStore(), migrate: async () => {} };
  }
  const path = await import("node:path");
  // `||`: SQLite opens an empty path as a temporary file, which would forget every account.
  const dbPath = configured || path.resolve(process.cwd(), "data/auth.db");
  const { openSqliteAuthStore } = await import("./auth/local/sqlite");
  const store = openSqliteAuthStore(dbPath);
  console.log(`[auth] SQLite store at ${dbPath}`);
  return { store, migrate: () => store.migrate() };
}

async function seedDemoUser(input: {
  auth: AuthDeps;
  store: AuthStore;
  demo: { enabled: true; credentials: { email: string; password: string } };
  config: Config;
  clock: Clock;
  pepper: string;
  minIterations: number;
}): Promise<void> {
  const email = input.demo.credentials.email;
  if (await input.store.findUserByEmail(email)) return;
  const passwordHash = await hashPassword(input.demo.credentials.password, input.pepper, {
    iterations: input.config.auth.passwordIterations,
    minIterations: input.minIterations,
  });
  try {
    input.auth.demoUserId = (await input.store.upsertUser({ email, passwordHash, role: "admin", now: input.clock.now() })).user.id;
    console.log(`[auth] demo account ${email} seeded`);
  } catch (error) {
    const existing = await input.store.findUserByEmail(email);
    if (existing) {
      input.auth.demoUserId = existing.id;
      return;
    }
    throw error;
  }
}

function mergeStringEnv(
  base: Record<string, string | undefined>,
  overlay?: Record<string, unknown>,
): Record<string, string | undefined> {
  if (!overlay) return base;
  const merged: Record<string, string | undefined> = { ...base };
  for (const [key, value] of Object.entries(overlay)) {
    if (typeof value === "string") merged[key] = value;
  }
  return merged;
}

/**
 * A typed facade over the store while it opens. Every request awaits `ready`
 * first, so the inner store is present by the time a method runs; the guard
 * keeps a mistake loud instead of acting on an empty database.
 */
class LazyBenchStore implements BenchStore {
  private inner: BenchStore | null = null;
  readonly ready: Promise<void>;

  constructor(opening: Promise<BenchStore>) {
    this.ready = opening.then((store) => {
      this.inner = store;
    });
  }

  private get store(): BenchStore {
    if (!this.inner) throw new Error("Benchmark storage is not ready.");
    return this.inner;
  }

  insertSuite(suite: BenchSuite, tasks: readonly BenchTask[]) { return this.store.insertSuite(suite, tasks); }
  getSuite(id: string) { return this.store.getSuite(id); }
  listSuites() { return this.store.listSuites(); }
  deleteSuite(id: string) { return this.store.deleteSuite(id); }
  listTasks(suiteId: string) { return this.store.listTasks(suiteId); }
  createRun(run: BenchRun) { return this.store.createRun(run); }
  getRun(id: string) { return this.store.getRun(id); }
  listRuns() { return this.store.listRuns(); }
  updateRun(id: string, patch: Parameters<BenchStore["updateRun"]>[1]) { return this.store.updateRun(id, patch); }
  deleteRun(id: string) { return this.store.deleteRun(id); }
  reserveSpend(id: string, maximum: number, limit: number) { return this.store.reserveSpend(id, maximum, limit); }
  settleSpend(id: string, reserved: number, actual: number) { return this.store.settleSpend(id, reserved, actual); }
  createItems(items: readonly BenchItem[]) { return this.store.createItems(items); }
  claimItems(options: ClaimOptions) { return this.store.claimItems(options); }
  releaseExpiredLeases(runId: string, now: number) { return this.store.releaseExpiredLeases(runId, now); }
  completeItem(id: string, result: ItemResult) { return this.store.completeItem(id, result); }
  requeueItem(id: string, error: string) { return this.store.requeueItem(id, error); }
  skipPending(runId: string) { return this.store.skipPending(runId); }
  skipItem(id: string) { return this.store.skipItem(id); }
  getItem(id: string) { return this.store.getItem(id); }
  listItems(runId: string, filter: ItemFilter, cursor: string | null, limit: number) {
    return this.store.listItems(runId, filter, cursor, limit);
  }
  countItems(runId: string) { return this.store.countItems(runId); }
  listRunItems(runId: string) { return this.store.listRunItems(runId); }
  saveJudgment(judgment: Parameters<BenchStore["saveJudgment"]>[0]) { return this.store.saveJudgment(judgment); }
  listJudgments(runId: string) { return this.store.listJudgments(runId); }
  saveLabel(label: Parameters<BenchStore["saveLabel"]>[0]) { return this.store.saveLabel(label); }
  deleteLabel(id: string) { return this.store.deleteLabel(id); }
  listLabels(limit?: number) { return this.store.listLabels(limit); }
  savePromptVersions(versions: Parameters<BenchStore["savePromptVersions"]>[0]) { return this.store.savePromptVersions(versions); }
  listPromptVersions(limit?: number) { return this.store.listPromptVersions(limit); }
  deletePromptVersion(id: string) { return this.store.deletePromptVersion(id); }
  saveWinnerRule(rule: Parameters<BenchStore["saveWinnerRule"]>[0]) { return this.store.saveWinnerRule(rule); }
  listWinnerRules() { return this.store.listWinnerRules(); }
  deleteWinnerRule(id: string) { return this.store.deleteWinnerRule(id); }
  saveDriftSchedule(schedule: Parameters<BenchStore["saveDriftSchedule"]>[0]) { return this.store.saveDriftSchedule(schedule); }
  listDriftSchedules() { return this.store.listDriftSchedules(); }
  deleteDriftSchedule(id: string) { return this.store.deleteDriftSchedule(id); }
  saveDriftRun(run: Parameters<BenchStore["saveDriftRun"]>[0]) { return this.store.saveDriftRun(run); }
  listDriftRuns(scheduleId?: string) { return this.store.listDriftRuns(scheduleId); }
  saveRequestLog(log: Parameters<BenchStore["saveRequestLog"]>[0]) { return this.store.saveRequestLog(log); }
  listRequestLogs(input: Parameters<BenchStore["listRequestLogs"]>[0]) { return this.store.listRequestLogs(input); }
  getRequestLog(id: string) { return this.store.getRequestLog(id); }
  clearRequestLogs() { return this.store.clearRequestLogs(); }
  pruneRequestLogs(before: number) { return this.store.pruneRequestLogs(before); }
  requestRollup(since: number, bucketMs: number) { return this.store.requestRollup(since, bucketMs); }
  requestSpendSince(since: number) { return this.store.requestSpendSince(since); }
  listRequestSamples(since: number, limit: number) { return this.store.listRequestSamples(since, limit); }
  keySpendSince(keyId: string, since: number) { return this.store.keySpendSince(keyId, since); }
  insertAccessKey(key: Parameters<BenchStore["insertAccessKey"]>[0], hash: string) { return this.store.insertAccessKey(key, hash); }
  listAccessKeys() { return this.store.listAccessKeys(); }
  revokeAccessKey(id: string, at: number) { return this.store.revokeAccessKey(id, at); }
  findAccessKeyByHash(hash: string) { return this.store.findAccessKeyByHash(hash); }
  touchAccessKey(id: string, at: number) { return this.store.touchAccessKey(id, at); }
}

async function seedBuiltinSuite(bench: BenchStore): Promise<void> {
  try {
    if (!(await bench.getSuite("builtin-smoke"))) {
      const { suite, tasks } = builtinSuite(Date.now());
      await bench.insertSuite(suite, tasks);
    }
  } catch {
    // A concurrent isolate may have seeded first.
  }
}
