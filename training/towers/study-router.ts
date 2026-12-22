import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { sha256 } from "../data/curation";
import { profileTowerModel, profileTowerRequest } from "./features";
import { runTowerHead } from "./head";
import { residualForModel, type PilotCheckpoint } from "./pilot-fit";
import { LOCAL_STUDY_DIRECTORY, type LocalStudyTask } from "./local-study-data";

export interface StudyModel {
  name: string;
  details: { context_length?: number };
  capabilities?: string[];
}

/** The 2026-11-30 study's E5 head: first choice per task, ranked from the saved original-prompt embeddings. */
export async function studyCheckpointPicks(
  tasks: readonly LocalStudyTask[], models: readonly StudyModel[], maxTokens: number,
  /** Embeddings for prompts outside the study, from the same pinned encoder. */
  embeddings?: Record<string, number[]>,
): Promise<Map<string, string>> {
  const [checkpointText, reportText, embeddingText] = await Promise.all([
    readFile(join(LOCAL_STUDY_DIRECTORY, "checkpoint.json"), "utf8"),
    readFile(join(LOCAL_STUDY_DIRECTORY, "report.json"), "utf8"),
    readFile(join(LOCAL_STUDY_DIRECTORY, "embeddings.json"), "utf8"),
  ]);
  const checkpoint = JSON.parse(checkpointText) as { fit: PilotCheckpoint };
  const report = JSON.parse(reportText) as { checkpointSha256: string; embeddingsSha256: string };
  if (sha256(JSON.stringify(checkpoint, null, 2) + "\n") !== report.checkpointSha256) throw new Error("The study checkpoint changed.");
  if (sha256(embeddingText) !== report.embeddingsSha256) throw new Error("The study embeddings changed.");
  const embedded = embeddings ?? JSON.parse(embeddingText) as Record<string, number[]>;
  const tags = models.map(({ name }) => name);
  const profiles = models.map(({ details, capabilities }) => profileTowerModel({
    contextLength: details.context_length ?? 0, openWeights: true,
    modalities: { input: capabilities?.includes("vision") ? ["text", "image"] : ["text"], output: ["text"] },
  }, [{ status: "active", supportedParameters: capabilities?.includes("tools") ? ["tools"] : [] }]));
  const picks = new Map<string, string>();
  for (const task of tasks) {
    const query = [...embedded[task.id]!, ...profileTowerRequest({ messages: [{ role: "user", content: task.prompt }], max_tokens: maxTokens }).features];
    const logit = runTowerHead({
      query: tags.map(() => query), model: profiles, residual: tags.map((tag) => residualForModel(checkpoint.fit, tag)),
    }, checkpoint.fit.weights).logit;
    picks.set(task.id, tags.map((modelId, index) => ({ modelId, logit: logit[index]! }))
      .sort((a, b) => b.logit - a.logit || a.modelId.localeCompare(b.modelId))[0]!.modelId);
  }
  return picks;
}

/** The study's per-model scores, keyed `${taskId}/${model}`. */
export async function studyScores(tasks: readonly LocalStudyTask[], tags: readonly string[]): Promise<Map<string, 0 | 1>> {
  const scores = new Map<string, 0 | 1>();
  for (const [index, model] of tags.entries()) {
    const shard = JSON.parse(await readFile(join(LOCAL_STUDY_DIRECTORY, `scores-${index}.json`), "utf8")) as
      { observations: { taskId: string; modelId: string; score: 0 | 1 }[] };
    for (const row of shard.observations) if (row.modelId === model) scores.set(`${row.taskId}/${model}`, row.score);
  }
  if (scores.size !== tasks.length * tags.length) throw new Error("The study score shards are incomplete.");
  return scores;
}
