import { newId } from "../../core/clock";
import { hashValue } from "../../core/rng";
import {
  candidateKey,
  type BenchItem,
  type BenchRun,
  type BenchSuite,
  type BenchTask,
  type Candidate,
  type RunConfig,
  type ScorerSpec,
  type SuiteSource,
  type TaskCategory,
} from "./schemas";

export interface SuiteInput {
  id?: string;
  name: string;
  description?: string;
  source: SuiteSource;
  license?: string;
  attribution?: string;
  tasks: readonly TaskDraft[];
  now: number;
}

/** Build a suite with deterministic task ids and a content hash over the tasks. */
export function buildSuite(input: SuiteInput): { suite: BenchSuite; tasks: BenchTask[] } {
  const suiteId = input.id ?? newId("suite");
  const tasks: BenchTask[] = input.tasks.map((task, index) => ({
    ...task,
    id: `${suiteId}_t${index}`,
    suiteId,
    index,
    category: task.category ?? "general",
    scorer: task.scorer ?? { kind: "none" as const },
  }));
  const suite: BenchSuite = {
    id: suiteId,
    name: input.name,
    description: input.description ?? "",
    source: input.source,
    ...(input.license ? { license: input.license } : {}),
    ...(input.attribution ? { attribution: input.attribution } : {}),
    contentHash: hashValue(tasks.map((task) => ({ messages: task.messages, scorer: task.scorer, expected: task.expected }))),
    taskCount: tasks.length,
    createdAt: input.now,
  };
  return { suite, tasks };
}

/** Public task shape accepted by upload parsers, before suite assembly. */
export interface TaskDraft {
  messages: { role: "system" | "user" | "assistant"; content: string }[];
  category?: TaskCategory;
  scorer?: ScorerSpec;
  expected?: unknown;
  meta?: Record<string, unknown>;
}

/** Sample tasks deterministically: stable order, seeded offsets when limiting. */
export function sampleTasks(tasks: readonly BenchTask[], taskLimit: number | undefined, seed: number): BenchTask[] {
  if (!taskLimit || taskLimit >= tasks.length) return [...tasks];
  // Deterministic stride rather than a shuffle: every category keeps representation
  // and the same seed always selects the same tasks.
  const start = seed % tasks.length;
  const selected: BenchTask[] = [];
  const seen = new Set<number>();
  for (let i = 0; selected.length < taskLimit && i < tasks.length * 2; i++) {
    const index = (start + i) % tasks.length;
    if (seen.has(index)) continue;
    seen.add(index);
    selected.push(tasks[index]!);
  }
  return selected.sort((a, b) => a.index - b.index);
}

/** Items are idempotent: the id is derived from the unique key. */
export function createRunItems(run: BenchRun, tasks: readonly BenchTask[], candidates: readonly Candidate[]): BenchItem[] {
  const items: BenchItem[] = [];
  for (const task of tasks) {
    for (const candidate of candidates) {
      for (let repeatIdx = 0; repeatIdx < run.config.repeats; repeatIdx++) {
        const key = candidateKey(candidate);
        items.push({
          id: `${run.id}|${task.id}|${key}|${repeatIdx}`,
          runId: run.id,
          taskId: task.id,
          candidateKey: key,
          candidate,
          repeatIdx,
          state: "pending",
          leasedUntil: null,
          attempts: 0,
          output: null,
          score: null,
          scoreDetail: null,
          finishReason: null,
          endpointId: null,
          providerServed: null,
          servedModel: null,
          ttfbMs: null,
          totalMs: null,
          tokensIn: null,
          tokensOut: null,
          costPico: 0,
          judgeCostPico: 0,
          error: null,
          requestLogId: null,
        });
      }
    }
  }
  return items;
}

export function buildRun(input: {
  id?: string;
  suite: BenchSuite;
  config: RunConfig;
  now: number;
  status?: BenchRun["status"];
}): BenchRun {
  return {
    id: input.id ?? newId("run"),
    suiteId: input.suite.id,
    suiteName: input.suite.name,
    status: input.status ?? "ready",
    config: input.config,
    manifest: null,
    summary: null,
    spendPico: 0,
    stoppedAtBudget: false,
    createdAt: input.now,
    startedAt: null,
    finishedAt: null,
    error: null,
  };
}
