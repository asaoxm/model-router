import type {
  BenchCandidate,
  BenchCandidateSummary,
  BenchComparison,
  BenchCounts,
  BenchItem,
  BenchReport,
  BenchRun,
  BenchRunConfig,
  BenchRunStatus,
  BenchStep,
  BenchSuite,
  BenchSummary,
  BenchTask,
} from "@/lib/api/schemas";

/**
 * Deterministic benchmark fixtures for the mock Admin API. A run is generated
 * from a suite and its candidates; stepping it marks a slice done with seeded
 * scores, so the console's progress, leaderboard and comparison all exercise
 * the same wire shapes as the real engine.
 */

const HOUR = 3_600_000;
const DAY = 86_400_000;
const now = Date.now();

const CATEGORIES = ["code", "math", "reasoning", "knowledge", "summarization", "general"] as const;

function hash(text: string): number {
  let value = 2166136261;
  for (let i = 0; i < text.length; i++) {
    value ^= text.charCodeAt(i);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}

function rand(seed: string): number {
  let state = hash(seed) || 1;
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function picoToUsd(pico: number): number {
  return pico / 1_000_000_000_000;
}

function makeTasks(suiteId: string, count: number): BenchTask[] {
  return Array.from({ length: count }, (_, index) => {
    const category = CATEGORIES[index % CATEGORIES.length]!;
    const a = (index % 9) + 2;
    const b = (index % 7) + 3;
    const answer = a * b;
    return {
      id: `${suiteId}_t${index}`,
      suiteId,
      index,
      category,
      messages: [
        {
          role: "user" as const,
          content:
            category === "math"
              ? `What is ${a} × ${b}? Reply with the number only.`
              : `Task ${index + 1} (${category}): give a short, correct answer.`,
        },
      ],
      scorer: category === "math" ? { kind: "numeric", tolerance: 0 } : { kind: "contains", value: "answer" },
      expected: category === "math" ? answer : "answer",
    };
  });
}

const SUITES: BenchSuite[] = [
  {
    id: "builtin-smoke",
    name: "Built-in smoke set",
    description: "60 tasks across code, math, reasoning, knowledge, summarization and general chat.",
    source: "builtin",
    contentHash: "sha256:builtin-smoke",
    taskCount: 60,
    createdAt: now - 6 * DAY,
  },
  {
    id: "code-review-24",
    name: "Code review, 24 tasks",
    description: "Small uploaded set that checks whether a reviewer catches the planted bug.",
    source: "upload",
    license: "CC BY 4.0",
    attribution: "Mock task set for the console.",
    contentHash: "sha256:code-review",
    taskCount: 24,
    createdAt: now - 3 * DAY,
  },
];

const TASKS = new Map<string, BenchTask[]>(SUITES.map((suite) => [suite.id, makeTasks(suite.id, suite.taskCount)]));

const CANDIDATE_INFO: Record<string, { quality: number; costPico: number; ttfbMs: number; totalMs: number; provider: string }> = {
  "openai/gpt-4o-mini": { quality: 0.78, costPico: 320, ttfbMs: 420, totalMs: 1_650, provider: "openai" },
  "anthropic/claude-3.5-haiku": { quality: 0.72, costPico: 260, ttfbMs: 380, totalMs: 1_420, provider: "anthropic" },
  "meta/llama-3.3-70b": { quality: 0.64, costPico: 90, ttfbMs: 520, totalMs: 1_980, provider: "together" },
  "router:router/rules": { quality: 0.76, costPico: 140, ttfbMs: 450, totalMs: 1_610, provider: "openai" },
};

function infoFor(candidate: BenchCandidate) {
  const key = candidate.kind === "model" ? candidate.modelId : candidate.routerId;
  return CANDIDATE_INFO[key] ?? { quality: 0.7, costPico: 200, ttfbMs: 450, totalMs: 1_700, provider: "openai" };
}

function keyFor(candidate: BenchCandidate): string {
  return candidate.kind === "model" ? `model:${candidate.modelId}` : `router:${candidate.routerId}`;
}

function labelFor(candidate: BenchCandidate): string {
  return candidate.kind === "model" ? candidate.modelId : candidate.routerId;
}

function makeItems(runId: string, tasks: readonly BenchTask[], config: BenchRunConfig): BenchItem[] {
  const items: BenchItem[] = [];
  for (const task of tasks) {
    for (const candidate of config.candidates) {
      for (let repeat = 0; repeat < config.repeats; repeat++) {
        const key = keyFor(candidate);
        const info = infoFor(candidate);
        const difficulty = 0.55 + rand(`${task.id}:${key}`) * 0.4;
        const passed = difficulty < info.quality;
        items.push({
          id: `${runId}|${task.id}|${key}|${repeat}`,
          runId,
          taskId: task.id,
          candidateKey: key,
          candidate,
          repeatIdx: repeat,
          state: "pending",
          attempts: 0,
          output: null,
          score: null,
          finishReason: null,
          endpointId: `${info.provider}:${key}`,
          providerServed: info.provider,
          servedModel: candidate.kind === "model" ? candidate.modelId : "openai/gpt-4o-mini",
          ttfbMs: null,
          totalMs: null,
          tokensIn: null,
          tokensOut: null,
          costPico: passed ? info.costPico : info.costPico,
          judgeCostPico: 0,
          error: null,
        });
      }
    }
  }
  return items;
}

function finishItem(item: BenchItem, task: BenchTask | undefined): BenchItem {
  const info = CANDIDATE_INFO[item.candidateKey.replace(/^model:|^router:/, "")] ?? infoFor(item.candidate);
  const difficulty = 0.55 + rand(`${item.taskId}:${item.candidateKey}`) * 0.4;
  const passed = difficulty < info.quality;
  const tokensIn = 40 + (hash(item.taskId) % 90);
  const tokensOut = 18 + (hash(`${item.candidateKey}:${item.taskId}`) % 70);
  return {
    ...item,
    state: "done",
    attempts: 1,
    output: passed ? String(task?.expected ?? "answer") : "The answer is 42, but I am not certain.",
    score: passed ? 1 : 0,
    finishReason: "stop",
    ttfbMs: info.ttfbMs + Math.round(rand(`${item.id}:ttfb`) * 90),
    totalMs: info.totalMs + Math.round(rand(`${item.id}:total`) * 240),
    tokensIn,
    tokensOut,
    costPico: info.costPico,
  };
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = (sorted.length - 1) / 2;
  const low = Math.floor(middle);
  const high = Math.ceil(middle);
  return sorted[low]! + (sorted[high]! - sorted[low]!) * (middle - low);
}

function summarize(items: BenchItem[], config: BenchRunConfig, spendPico: number): BenchSummary {
  const byCandidate = new Map<string, BenchItem[]>();
  for (const item of items) {
    const bucket = byCandidate.get(item.candidateKey) ?? [];
    bucket.push(item);
    byCandidate.set(item.candidateKey, bucket);
  }

  const candidates: BenchCandidateSummary[] = config.candidates.map((candidate) => {
    const key = keyFor(candidate);
    const rows = byCandidate.get(key) ?? [];
    const completed = rows.filter((row) => row.state === "done");
    const correct = completed.filter((row) => row.score === 1).length;
    const costPico = rows.reduce((sum, row) => sum + row.costPico + row.judgeCostPico, 0);
    const latency = completed.map((row) => row.totalMs).filter((value): value is number => typeof value === "number");
    const tokens = completed.reduce((sum, row) => sum + (row.tokensIn ?? 0) + (row.tokensOut ?? 0), 0);
    const score = completed.length ? correct / completed.length : null;
    return {
      candidateKey: key,
      label: labelFor(candidate),
      tasks: new Set(rows.map((row) => row.taskId)).size,
      completed: completed.length,
      errors: rows.filter((row) => row.state === "failed").length,
      skipped: rows.filter((row) => row.state === "skipped").length,
      errorRate: rows.length ? rows.filter((row) => row.state === "failed").length / rows.length : 0,
      score,
      scoreCI: null,
      passRate: score,
      passCI: null,
      correctCount: correct,
      costPico,
      costPer1kTasksPico: completed.length ? (costPico / completed.length) * 1_000 : 0,
      costPerCorrectPico: correct ? Math.round(costPico / correct) : null,
      ttfbMedianMs: median(completed.map((row) => row.ttfbMs).filter((value): value is number => typeof value === "number")),
      ttfbP95Ms: null,
      totalMedianMs: median(latency),
      totalP95Ms: null,
      tokensPerSecMedian: completed.length
        ? median(completed.map((row) => ((row.tokensOut ?? 0) * 1_000) / Math.max(1, (row.totalMs ?? 1) - (row.ttfbMs ?? 0))))
        : null,
      energyWhEstimate: (tokens / 1_000) * 0.09,
      bestValue: false,
      lowSample: completed.length < 50,
    };
  });

  const ranked = candidates.filter((candidate) => candidate.score !== null);
  if (ranked.length > 0) {
    const best = ranked.reduce((winner, candidate) =>
      (candidate.score ?? 0) > (winner.score ?? 0) ||
      ((candidate.score ?? 0) === (winner.score ?? 0) && candidate.costPer1kTasksPico < winner.costPer1kTasksPico)
        ? candidate
        : winner,
    );
    best.bestValue = true;
  }

  const tasks = new Set(items.map((item) => item.taskId)).size;
  const summary: BenchSummary = {
    candidates,
    tasks,
    items: items.length,
    done: items.filter((item) => item.state === "done").length,
    failed: items.filter((item) => item.state === "failed").length,
    skipped: items.filter((item) => item.state === "skipped").length,
    pending: items.filter((item) => item.state === "pending" || item.state === "leased").length,
    spendPico,
    stoppedAtBudget: false,
    lowSample: tasks < 50,
    sampleNote:
      tasks < 50 ? "Fewer than 50 tasks: the intervals are wide, so this is a rough check." : `Based on ${tasks} tasks.`,
    energy: {
      basis: "estimate",
      tableVersion: "estimate-v1",
      caveat: "Estimated from tokens and a fixed table by model size. It is a comparison aid, not a measurement.",
    },
  };

  // A judged head-to-head run gets its verdicts in the mock too, so the console
  // can exercise the same card the engine produces.
  const [first, second] = config.candidates;
  if (config.mode === "pairwise" && first && second) {
    const similar = config.candidates.length === 2;
    if (similar) {
      const perTask = new Map<string, { first?: number | null; second?: number | null }>();
      for (const item of items) {
        if (item.state !== "done") continue;
        const entry = perTask.get(item.taskId) ?? {};
        if (item.candidateKey === keyFor(first)) entry.first = item.score;
        if (item.candidateKey === keyFor(second)) entry.second = item.score;
        perTask.set(item.taskId, entry);
      }
      let firstWins = 0;
      let secondWins = 0;
      let ties = 0;
      for (const pair of perTask.values()) {
        if (pair.first == null || pair.second == null) continue;
        if (pair.first > pair.second) firstWins += 1;
        else if (pair.second > pair.first) secondWins += 1;
        else ties += 1;
      }
      summary.pairwise = {
        first: { key: keyFor(first), label: labelFor(first) },
        second: { key: keyFor(second), label: labelFor(second) },
        firstWins,
        secondWins,
        ties,
        judged: firstWins + secondWins + ties,
        errors: 0,
        skipped: 0,
        pValue: mockMcNemar(firstWins, secondWins),
      };
    }
  }

  return summary;
}

/** Exact two-sided McNemar, small enough to keep in the mock. */
function mockMcNemar(firstWins: number, secondWins: number): number {
  const n = firstWins + secondWins;
  if (n === 0) return 1;
  let choose = 1;
  let tail = 0;
  const stop = Math.min(firstWins, secondWins);
  for (let k = 0; k <= stop; k++) {
    if (k > 0) choose = (choose * (n - k + 1)) / k;
    tail += choose;
  }
  return Math.min(1, (2 * tail) / 2 ** n);
}

function buildRun(input: {
  id: string;
  suite: BenchSuite;
  config: BenchRunConfig;
  status: BenchRun["status"];
  createdAt: number;
  startedAt?: number | null;
  finishedAt?: number | null;
}): { run: BenchRun; items: BenchItem[] } {
  const tasks = TASKS.get(input.suite.id) ?? [];
  const items = makeItems(input.id, tasks.slice(0, input.config.taskLimit ?? tasks.length), input.config);
  const run: BenchRun = {
    id: input.id,
    suiteId: input.suite.id,
    suiteName: input.suite.name,
    status: input.status,
    config: input.config,
    manifest:
      input.status === "ready"
        ? null
        : {
            catalogVersion: "2026.11.24",
            gatewayVersion: "0.1.0",
            policyVersion: "rules-v3",
            suiteHash: input.suite.contentHash,
            configHash: "sha256:mock-config",
            startedAt: input.startedAt ?? input.createdAt,
            endpointsServed: Object.fromEntries(
              input.config.candidates.map((candidate) => [keyFor(candidate), [`${infoFor(candidate).provider}:${keyFor(candidate)}`]]),
            ),
            energyTableVersion: "estimate-v1",
          },
    summary: null,
    spendPico: 0,
    stoppedAtBudget: false,
    createdAt: input.createdAt,
    startedAt: input.startedAt ?? null,
    finishedAt: input.finishedAt ?? null,
    error: null,
  };
  return { run, items };
}

const RUNS: BenchRun[] = [];
const ITEMS = new Map<string, BenchItem[]>();

function configFor(suiteId: string, candidates: BenchCandidate[], budgetUsd: number): BenchRunConfig {
  return {
    suiteId,
    sampleSeed: 0,
    candidates,
    pinProvider: true,
    temperature: 0,
    maxTokens: 1_024,
    localThinking: "on" as const,
    repeats: 1,
    concurrency: 4,
    perProviderConcurrency: 2,
    budgetUsd,
    mode: "score",
  };
}

function seedCompleted(): void {
  const suite = SUITES[0]!;
  const config = configFor(suite.id, [
    { kind: "model", modelId: "openai/gpt-4o-mini", providerId: "openai" },
    { kind: "model", modelId: "meta/llama-3.3-70b", providerId: "together" },
    { kind: "router", routerId: "router/rules" },
  ], 0.4);
  const { run, items } = buildRun({
    id: "run_mock_smoke",
    suite,
    config,
    status: "completed",
    createdAt: now - 5 * HOUR,
    startedAt: now - 5 * HOUR,
    finishedAt: now - 4 * HOUR - 20 * 60_000,
  });
  const done = items.map((item) => finishItem(item, TASKS.get(suite.id)?.find((task) => task.id === item.taskId)));
  run.spendPico = done.reduce((sum, item) => sum + item.costPico + item.judgeCostPico, 0);
  run.summary = summarize(done, config, run.spendPico);
  // Demo a head-to-head verdict so the console has a mock to render.
  run.config.mode = "pairwise";
  run.summary = {
    ...run.summary,
    pairwise: {
      first: { key: "model:openai/gpt-4o-mini", label: "openai/gpt-4o-mini" },
      second: { key: "router:router/rules", label: "router/rules" },
      firstWins: 34,
      secondWins: 18,
      ties: 8,
      judged: 60,
      errors: 0,
      skipped: 0,
      pValue: 0.012,
    },
  };
  RUNS.push(run);
  ITEMS.set(run.id, done);
}

function seedRunning(): void {
  const suite = SUITES[1]!;
  const config = configFor(suite.id, [
    { kind: "model", modelId: "anthropic/claude-3.5-haiku", providerId: "anthropic" },
    { kind: "model", modelId: "openai/gpt-4o-mini", providerId: "openai" },
  ], 0.2);
  const { run, items } = buildRun({
    id: "run_mock_review",
    suite,
    config,
    status: "running",
    createdAt: now - 40 * 60_000,
    startedAt: now - 38 * 60_000,
  });
  const completed = Math.floor(items.length * 0.6);
  const partly = items.map((item, index) =>
    index < completed ? finishItem(item, TASKS.get(suite.id)?.find((task) => task.id === item.taskId)) : item,
  );
  run.spendPico = partly.reduce((sum, item) => sum + (item.state === "done" ? item.costPico : 0), 0);
  RUNS.push(run);
  ITEMS.set(run.id, partly);
}

function seedPaused(): void {
  const suite = SUITES[0]!;
  const config = configFor(suite.id, [{ kind: "router", routerId: "router/tiny" }], 0.05);
  const { run, items } = buildRun({
    id: "run_mock_paused",
    suite,
    config,
    status: "paused",
    createdAt: now - 2 * DAY,
    startedAt: now - 2 * DAY,
  });
  const completed = Math.floor(items.length * 0.3);
  const partly = items.map((item, index) =>
    index < completed ? finishItem(item, TASKS.get(suite.id)?.find((task) => task.id === item.taskId)) : item,
  );
  run.spendPico = partly.reduce((sum, item) => sum + (item.state === "done" ? item.costPico : 0), 0);
  RUNS.push(run);
  ITEMS.set(run.id, partly);
}

seedCompleted();
seedRunning();
seedPaused();

/** Demo mode: keeps a created task set for this browser session. */
export function addMockSuite(input: { name: string; description: string; tasks: Array<Omit<BenchTask, "id" | "suiteId" | "index">> }): BenchSuite {
  const id = `suite_demo_${SUITES.length + 1}`;
  const suite: BenchSuite = {
    id, name: input.name, description: input.description, source: "manual",
    contentHash: `sha256:${id}`, taskCount: input.tasks.length, createdAt: Date.now(),
  };
  SUITES.push(suite);
  TASKS.set(id, input.tasks.map((task, index) => ({ ...task, id: `${id}:${index}`, suiteId: id, index })));
  return suite;
}

export function listMockSuites(): BenchSuite[] {
  return [...SUITES];
}

export function getMockSuite(id: string): { suite: BenchSuite; tasks: BenchTask[] } | null {
  const suite = SUITES.find((entry) => entry.id === id);
  if (!suite) return null;
  return { suite, tasks: TASKS.get(id) ?? [] };
}

export function listMockRuns(): BenchRun[] {
  return [...RUNS].sort((a, b) => b.createdAt - a.createdAt);
}

export function getMockRun(id: string): BenchRun | null {
  return RUNS.find((run) => run.id === id) ?? null;
}

export function getMockItems(id: string): BenchItem[] {
  return [...(ITEMS.get(id) ?? [])];
}

export function mockCounts(id: string): BenchCounts {
  const counts: BenchCounts = { pending: 0, leased: 0, done: 0, failed: 0, skipped: 0 };
  for (const item of ITEMS.get(id) ?? []) counts[item.state] += 1;
  return counts;
}

export function mockProgress(id: string): number {
  const counts = mockCounts(id);
  const total = Math.max(1, counts.pending + counts.leased + counts.done + counts.failed + counts.skipped);
  return Math.round(((counts.done + counts.failed + counts.skipped) / total) * 100);
}

export function createMockRun(config: BenchRunConfig): BenchRun {
  const suite = SUITES.find((entry) => entry.id === config.suiteId);
  if (!suite) throw new Error("Task set not found.");
  const id = `run_${Date.now().toString(36)}`;
  const { run, items } = buildRun({ id, suite, config, status: "ready", createdAt: Date.now() });
  RUNS.push(run);
  ITEMS.set(id, items);
  return run;
}

export function controlMockRun(id: string, action: "start" | "pause" | "resume" | "cancel" | "finalize"): BenchRun | null {
  const run = getMockRun(id);
  if (!run) return null;
  if (action === "start" && (run.status === "ready" || run.status === "paused")) {
    run.status = "running";
    run.startedAt = run.startedAt ?? Date.now();
  } else if (action === "pause" && (run.status === "running" || run.status === "ready")) {
    run.status = "paused";
  } else if (action === "resume" && run.status === "paused") {
    run.status = "running";
  } else if (action === "cancel" && run.status !== "completed" && run.status !== "cancelled") {
    run.status = "cancelled";
    run.finishedAt = Date.now();
    const items = ITEMS.get(id) ?? [];
    for (const item of items) if (item.state === "pending" || item.state === "leased") item.state = "skipped";
    run.summary = summarize(items, run.config, run.spendPico);
  } else if (action === "finalize" && run.status !== "completed") {
    finishMockRun(run);
  }
  return run;
}

export function cloneMockRun(id: string): BenchRun | null {
  const run = getMockRun(id);
  if (!run) return null;
  return createMockRun(run.config);
}

function finishMockRun(run: BenchRun): void {
  const items = ITEMS.get(run.id) ?? [];
  run.status = "completed";
  run.finishedAt = Date.now();
  run.spendPico = items.reduce((sum, item) => sum + item.costPico + item.judgeCostPico, 0);
  run.summary = summarize(items, run.config, run.spendPico);
}

/** One mock step: finish the next slice, then complete and summarize if idle. */
export function stepMockRun(id: string): { step: BenchStep; run: BenchRun } | null {
  const run = getMockRun(id);
  if (!run) return null;
  if (run.status === "ready") controlMockRun(id, "start");
  if (run.status !== "running") {
    return {
      step: { executed: 0, status: run.status, done: run.status === "completed", needsFinalize: run.status === "finalizing", spendPico: run.spendPico, stoppedAtBudget: run.stoppedAtBudget },
      run,
    };
  }

  const tasks = TASKS.get(run.suiteId) ?? [];
  const items = ITEMS.get(id) ?? [];
  let executed = 0;
  for (const item of items) {
    if (executed >= 20) break;
    if (item.state !== "pending") continue;
    const task = tasks.find((entry) => entry.id === item.taskId);
    Object.assign(item, finishItem(item, task));
    run.spendPico += item.costPico + item.judgeCostPico;
    executed++;
  }
  if (!items.some((item) => item.state === "pending" || item.state === "leased")) finishMockRun(run);
  const finalStatus = run.status as BenchRunStatus;
  return {
    step: {
      executed,
      status: finalStatus,
      done: finalStatus === "completed",
      needsFinalize: false,
      spendPico: run.spendPico,
      stoppedAtBudget: false,
    },
    run,
  };
}

export function mockEstimate(config: BenchRunConfig) {
  const suite = SUITES.find((entry) => entry.id === config.suiteId);
  const tasks = Math.min(suite?.taskCount ?? 0, config.taskLimit ?? Infinity);
  const items = tasks * config.candidates.length * config.repeats;
  const costPico = config.candidates.reduce((sum, candidate) => {
    const info = infoFor(candidate);
    return sum + info.costPico * tasks * config.repeats;
  }, 0);
  const estimatedUsd = picoToUsd(costPico);
  return {
    tasks,
    items,
    costPico,
    estimatedUsd: Number(estimatedUsd.toFixed(4)),
    estimatedMinutes: Math.max(1, Math.round((items * 2.1) / Math.max(1, config.concurrency) / 60)),
    judgeCostPico: 0,
    unpricedCandidates: config.candidates.filter((candidate) => candidate.kind === "router").map((candidate) => (candidate as { routerId: string }).routerId),
    caveats: [
      "An estimate from catalog prices and an approximate token count, not a quote.",
      "Prompt tokens are estimated; provider-reported usage decides the real spend.",
    ],
  };
}

export function compareMockRun(id: string, a: string, b: string): BenchComparison | null {
  const run = getMockRun(id);
  if (!run) return null;
  const items = ITEMS.get(id) ?? [];
  const aKey = a.includes(":") ? a : a.startsWith("router/") ? `router:${a}` : `model:${a}`;
  const bKey = b.includes(":") ? b : b.startsWith("router/") ? `router:${b}` : `model:${b}`;
  const byTask = (key: string) => {
    const map = new Map<string, number>();
    for (const item of items) {
      if (item.candidateKey !== key || item.state !== "done" || item.score === null) continue;
      map.set(item.taskId, item.score);
    }
    return map;
  };
  const first = byTask(aKey);
  const second = byTask(bKey);
  const paired = [...first.keys()].filter((taskId) => second.has(taskId));
  if (paired.length === 0) return null;
  const aOnly = paired.filter((taskId) => first.get(taskId) === 1 && second.get(taskId) === 0).length;
  const bOnly = paired.filter((taskId) => second.get(taskId) === 1 && first.get(taskId) === 0).length;
  const scoreA = paired.reduce((sum, taskId) => sum + first.get(taskId)!, 0) / paired.length;
  const scoreB = paired.reduce((sum, taskId) => sum + second.get(taskId)!, 0) / paired.length;
  const total = aOnly + bOnly;
  const pValue = total === 0 ? 1 : Math.min(1, 2 * Math.pow(0.5, total));
  const difference = scoreA - scoreB;
  const sentence =
    pValue < 0.05 && difference > 0
      ? `${aKey} was clearly better: ${(difference * 100).toFixed(1)} points higher than ${bKey}.`
      : pValue < 0.05 && difference < 0
        ? `${aKey} scored ${(Math.abs(difference) * 100).toFixed(1)} points lower than ${bKey}.`
        : `${aKey} and ${bKey} scored ${Math.abs(difference) < 0.05 ? "the same" : `${(Math.abs(difference) * 100).toFixed(1)} points apart`} within this sample. No clear difference.`;
  return {
    a: aKey,
    b: bKey,
    tasks: paired.length,
    scoreA,
    scoreB,
    difference,
    interval: null,
    pValue,
    adjustedPValue: pValue,
    clear: pValue < 0.05,
    discordant: { aOnly, bOnly },
    judged: false,
    sentence,
  };
}

export function reportMockRun(id: string, routerKey: string, baselineKey: string): BenchReport | null {
  const run = getMockRun(id);
  if (!run || !run.summary) return null;
  const find = (key: string) => run.summary!.candidates.find((candidate) => candidate.candidateKey === key);
  const router = find(routerKey.includes(":") ? routerKey : `router:${routerKey}`);
  const baseline = find(baselineKey.includes(":") ? baselineKey : `router:${baselineKey}`);
  if (!router || !baseline || router.score === null || !baseline.score) return null;
  const qualityRetained = router.score / baseline.score;
  return {
    routerKey: router.candidateKey,
    baselineKey: baseline.candidateKey,
    tasks: run.summary.tasks,
    qualityRetained,
    costSaved: baseline.costPer1kTasksPico ? 1 - router.costPer1kTasksPico / baseline.costPer1kTasksPico : null,
    latencySaved: null,
    energySaved: null,
    oracleRegret: null,
    routingAccuracy: null,
    pareto: run.summary.candidates
      .filter((candidate) => candidate.score !== null)
      .map((candidate) => ({ id: candidate.candidateKey, score: candidate.score!, costPico: candidate.costPer1kTasksPico })),
    headline:
      run.summary.tasks >= 50
        ? `${router.label} kept ${Math.round(qualityRetained * 100)}% of ${baseline.label} quality at ${Math.round((router.costPer1kTasksPico / Math.max(1, baseline.costPer1kTasksPico)) * 100)}% of the cost.`
        : null,
    note:
      run.summary.tasks < 50
        ? "Fewer than 50 paired tasks: treat these ratios as a rough check."
        : "Ratios use paired tasks completed by both candidates.",
    energy: { basis: "estimate", tableVersion: "estimate-v1" },
  };
}

export function mockItemCostUsd(item: BenchItem): number {
  return picoToUsd(item.costPico + item.judgeCostPico);
}
