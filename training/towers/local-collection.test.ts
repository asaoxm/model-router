import { describe, expect, it } from "vitest";
import {
  COLLECTION_OPTIONS, collectionAssignment, collectionShardCount, createCollectionJob,
  isRepeatLimitNoAnswer, mergeScoreShard, parseCollectionJob, parseScoreShard, scoreCollectionAnswer, type CollectionJob, type ScoreShard,
} from "./local-collection";
import type { PilotTask } from "./pilot-tasks";

const source = {
  id: "collector-test", version: "1", license: "test-fixture", attribution: "ModelRouter tests", use: "diagnostic",
};
const roster = [
  { tag: "example:small", digest: "a".repeat(64) },
  { tag: "example:large", digest: "b".repeat(64) },
];
const tasks: PilotTask[] = [
  { id: "alpha", family: "alpha", category: "math", split: "train", difficulty: "easy",
    outputFormat: "number", prompt: "What is four plus two? Return the number.", scorer: { kind: "numeric", expected: 6 } },
  { id: "beta", family: "beta", category: "instruction", split: "train", difficulty: "easy",
    outputFormat: "plain", prompt: "Answer with the word cedar only.", scorer: { kind: "exact", expected: "cedar" } },
  { id: "gamma", family: "gamma", category: "formatting", split: "development", difficulty: "easy",
    outputFormat: "json", prompt: "Return the JSON array containing the numbers 3 and 5.", scorer: { kind: "json", expected: [3, 5] } },
];

function create(tasksToPin: readonly PilotTask[] = tasks, ollamaVersion = "0.40.18") {
  return createCollectionJob({ dataset: { source, tasks: tasksToPin }, roster, ollamaVersion, tasksPerShard: 2 });
}

function shard(job: CollectionJob, id: number, cells: ScoreShard["cells"]): ScoreShard {
  return { jobSha256: job.jobSha256, id, model: collectionAssignment(job, id).model, cells };
}

describe("frozen collection jobs", () => {
  it("reproduces the manifest and detects dataset or runtime changes", () => {
    const job = create();
    expect(create()).toEqual(job);
    expect(parseCollectionJob(JSON.parse(JSON.stringify(job)))).toEqual(job);
    expect(job.options).toEqual(COLLECTION_OPTIONS);
    expect(job.scorer).toBe("pilot-answer-v2");

    const changedRuntime = create(tasks, "0.40.19");
    expect(changedRuntime.datasetSha256).toBe(job.datasetSha256);
    expect(changedRuntime.jobSha256).not.toBe(job.jobSha256);
    expect(() => parseCollectionJob({ ...job, ollamaVersion: changedRuntime.ollamaVersion })).toThrow(/checksum/);

    const changedDataset = create(tasks.slice(1));
    expect(changedDataset.datasetSha256).not.toBe(job.datasetSha256);
    expect(() => parseCollectionJob({ ...job, dataset: changedDataset.dataset })).toThrow(/checksum/);
  });

  it("assigns model-major shards and preserves the final partial batch for each model", () => {
    const job = create();
    expect(collectionShardCount(job)).toBe(4);
    const assignments = [0, 1, 2, 3].map((id) => collectionAssignment(job, id));
    expect(assignments.map(({ model, tasks }) => [model.tag, tasks.map(({ id }) => id)])).toEqual([
      ["example:small", ["alpha", "beta"]], ["example:small", ["gamma"]],
      ["example:large", ["alpha", "beta"]], ["example:large", ["gamma"]],
    ]);
    expect(() => collectionAssignment(job, -1)).toThrow(/outside the frozen assignment/);
    expect(() => collectionAssignment(job, 4)).toThrow(/outside the frozen assignment/);
  });

  it("pins the span protocol and accepts normalized listed answers only", () => {
    const task = {
      ...tasks[1]!, category: "extraction", scorer: { kind: "span", expected: ["the Red Gate", "Scarlet Gate"] },
    } satisfies CollectionJob["dataset"]["tasks"][number];
    const job = createCollectionJob({ dataset: { source, tasks: [task] }, roster, ollamaVersion: "0.40.18", tasksPerShard: 2 });
    expect(parseCollectionJob(job).scorer).toBe("objective-answer-v2");
    expect(scoreCollectionAnswer(task, " RED GATE. ")).toBe(1);
    expect(scoreCollectionAnswer(task, "A scarlet gate")).toBe(1);
    expect(scoreCollectionAnswer(task, "The Red Gate is my answer.")).toBe(0);
    expect(scoreCollectionAnswer(task, "the")).toBe(0);
  });

  it("identifies only the documented local repeat-limit abort as a scored no-answer", () => {
    expect(isRepeatLimitNoAnswer(500, '{"error":"prediction aborted, token repeat limit reached"}')).toBe(true);
    expect(isRepeatLimitNoAnswer(500, '{"error":"internal failure"}')).toBe(false);
    expect(isRepeatLimitNoAnswer(429, '{"error":"prediction aborted, token repeat limit reached"}')).toBe(false);
  });

  it.each([
    { guard: "held-out prompts", altered: [{ ...tasks[0]!, split: "test" }] },
    { guard: "duplicate task IDs", altered: [tasks[0]!, { ...tasks[1]!, id: tasks[0]!.id }] },
    { guard: "normalized duplicate prompts", altered: [tasks[0]!, { ...tasks[1]!, prompt: tasks[0]!.prompt.toUpperCase().replaceAll(" ", "  ") }] },
    { guard: "families crossing splits", altered: [tasks[0]!, { ...tasks[2]!, family: tasks[0]!.family }] },
  ] satisfies { guard: string; altered: PilotTask[] }[])("rejects $guard", ({ altered }) => {
    expect(() => create(altered)).toThrow(/Collection tasks contain/);
  });
});

describe("score shard identity and merge", () => {
  const first = { taskId: "alpha", score: 1, worker: "laptop", elapsedMs: 43 } as const;
  const later = { taskId: "beta", score: 0, worker: "worker-b", elapsedMs: 82 } as const;

  it("rejects score files from another job, model build, or task assignment", () => {
    const job = create();
    const existing = shard(job, 0, [first]);
    expect(parseScoreShard(existing, job, 0)).toEqual(existing);
    expect(() => parseScoreShard(existing, create(tasks, "0.40.19"), 0)).toThrow(/does not match/);
    expect(() => parseScoreShard({ ...existing, model: { ...existing.model, digest: roster[1]!.digest } }, job, 0)).toThrow(/model digest/);
    expect(() => parseScoreShard(shard(job, 0, [{ ...first, taskId: "gamma" }]), job, 0)).toThrow(/unassigned cell/);
    expect(() => parseScoreShard(shard(job, 0, [first, first]), job, 0)).toThrow(/duplicate/);
  });

  it("merges partial results idempotently and preserves the first matching score provenance", () => {
    const job = create();
    const existing = shard(job, 0, [first]);
    const incoming = shard(job, 0, [later, { ...first, worker: "worker-b", elapsedMs: 8 }]);
    const merged = mergeScoreShard(job, 0, existing, incoming);
    expect(merged.cells).toEqual([first, later]);
    expect(mergeScoreShard(job, 0, merged, incoming)).toEqual(merged);
    expect(existing.cells).toEqual([first]);
  });

  it("rejects a conflicting label without changing the existing results", () => {
    const job = create();
    const existing = shard(job, 0, [first]);
    const conflicting = shard(job, 0, [later, { ...first, score: 0, worker: "worker-b" }]);
    expect(() => mergeScoreShard(job, 0, existing, conflicting)).toThrow(/Conflicting score in shard 0/);
    expect(existing.cells).toEqual([first]);
  });
});
