import { readFileSync, writeFileSync } from "node:fs";
import { loadCatalogIndex } from "../server/catalog/load";
import { WORKERS_AI_ACCOUNT, WORKERS_AI_MODELS, WORKERS_AI_PROVIDER, WORKERS_AI_TOKEN } from "../server/catalog/workers-ai";
import { systemClock } from "../server/core/clock";
import { buildRoutingReport } from "../server/bench/stats/report";
import { compareCandidates } from "../server/bench/compare";
import { MemoryBenchStore } from "../server/bench/core/memory";
import { candidateKey, runConfigSchema } from "../server/bench/core/schemas";
import { BenchEngine } from "../server/bench/engine/engine";
import { createGatewayBenchExecutor } from "../server/bench/executor";
import { builtinSuite } from "../server/bench/sources/builtin";
import { defaultPolicy } from "../server/router/policy";
import { planRoute } from "../server/router/plan";
import { holm } from "../server/bench/stats/holm";
import { ProfileIndex } from "../server/research/index";

const args = process.argv.slice(2);
const live = args.includes("--live");
const output = args.find((arg) => arg.startsWith("--out="))?.slice("--out=".length);
const account = process.env[WORKERS_AI_ACCOUNT]?.trim() || undefined;
const token = process.env[WORKERS_AI_TOKEN]?.trim() || undefined;
if (live && (!account || !token)) {
  console.error(`Live mode requires ${WORKERS_AI_ACCOUNT} and ${WORKERS_AI_TOKEN}.`);
  process.exit(2);
}

const catalog = loadCatalogIndex(
  readFileSync("catalog/snapshot.json", "utf8"),
  readFileSync("catalog/research/routing-catalog.json", "utf8"),
  account ?? "00000000000000000000000000000000",
);
const context = {
  catalog, policy: defaultPolicy(), configuredProviders: new Set([WORKERS_AI_PROVIDER]), seed: 42,
  research: ProfileIndex.parse(readFileSync("catalog/research/index.json", "utf8")),
};
const store = new MemoryBenchStore();
const { suite, tasks } = builtinSuite(systemClock.now());
const config = runConfigSchema.parse({
  suiteId: suite.id,
  candidates: [
    { kind: "router", routerId: "router/smart" },
    { kind: "router", routerId: "router/rules" },
    ...WORKERS_AI_MODELS.map((model) => ({ kind: "model", modelId: model.id, providerId: WORKERS_AI_PROVIDER })),
  ],
  budgetUsd: 0.10, temperature: 0, maxTokens: 256, pinProvider: true,
  sampleSeed: 42, concurrency: 1, perProviderConcurrency: 1,
});

function writeReport(report: unknown): void {
  const content = `${JSON.stringify(report, null, 2)}\n`;
  if (output) writeFileSync(output, content);
  else process.stdout.write(content);
}

if (!live) {
  const picks = tasks.map((task) => ({
    taskId: task.id,
    category: task.category,
    picks: Object.fromEntries(config.candidates.map((candidate) => {
      const model = candidate.kind === "model" ? candidate.modelId : candidate.routerId;
      const plan = planRoute({
        model, messages: task.messages, max_tokens: config.maxTokens,
        provider: { only: [WORKERS_AI_PROVIDER], allow_fallbacks: candidate.kind === "router" },
      }, { ...context, now: 0 });
      return [candidateKey(candidate), plan.attempts.map((attempt) => attempt.modelId)];
    })),
  }));
  writeReport({ mode: "plan-only", suite: suite.id, requests: tasks.length * config.candidates.length, config, picks });
} else {
  const executor = createGatewayBenchExecutor({
    routing: context, clock: systemClock, keyFor: (provider) => provider === WORKERS_AI_PROVIDER ? token! : null,
  });
  const engine = new BenchEngine({
    store, clock: systemClock, executor, versions: { catalogVersion: catalog.version, gatewayVersion: "router-smoke", policyVersion: "default" },
    sizeClassForModel: (model) => catalog.getModel(model)?.sizeClass,
  });
  await store.insertSuite(suite, tasks);
  const { id } = await engine.createRun({ suiteId: suite.id, config });
  await engine.start(id);
  while (!(await engine.runStep(id)).needsFinalize) {
    // Keep progress on stderr so JSON output can be redirected.
    const counts = await store.countItems(id);
    console.error(`[router-smoke] ${counts.done} done, ${counts.failed} failed, ${counts.skipped} skipped`);
  }
  const run = await engine.finalize(id);
  const items = await store.listRunItems(id);
  const routerKey = "router:router/smart";
  const baselines = config.candidates.map(candidateKey).filter((key) => key !== routerKey);
  const comparisons = baselines.flatMap((baselineKey) => {
    const compared = compareCandidates({ items, tasks, a: routerKey, b: baselineKey, seed: config.sampleSeed });
    const routing = buildRoutingReport({ items, tasks, routerKey, baselineKey,
      sizeClassByModel: Object.fromEntries(WORKERS_AI_MODELS.map((model) => [model.id, model.tier])),
    });
    return compared && routing ? [{ compared, routing }] : [];
  });
  const adjusted = holm(comparisons.map(({ compared }) => compared.pValue));
  writeReport({
    mode: "live", run, counts: await store.countItems(id), expectedTasksPerCandidate: tasks.length,
    comparisons: comparisons.map(({ compared, routing }, index) => ({
      compared: { ...compared, adjustedPValue: adjusted[index], clear: adjusted[index]! < 0.05,
        sentence: adjusted[index]! >= 0.05 || compared.difference === 0 ? "No clear difference."
          : `${compared.difference > 0 ? compared.a : compared.b} was clearly better on these paired smoke tasks.` },
      routing,
    })),
    items: items.map(({ output: _output, scoreDetail: _detail, error: _error, ...item }) => item),
  });
}
