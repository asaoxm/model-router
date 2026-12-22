/**
 * Route-or-rewrite pilot. Rewrites the 216 local-study prompts with the project's
 * prompt optimizer, answers both the original prompts (a control on today's
 * runtime) and the rewrites with the same eight Ollama builds and decode settings,
 * and compares against the scores captured for the 2026-11-30 local training study.
 *
 * Steps are resumable. Raw prompts, rewrites and scores stay in the ignored
 * training/data/exports directory.
 *
 *   OLLAMA_ORIGIN=http://127.0.0.1:11435 OLLAMA_MODELS=/path/to/models \
 *     tsx training/towers/route-or-rewrite.ts rewrite|answer|compare
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { createOllamaPromptOptimizer } from "../../server/adapters/ollama-optimizer";
import { mcnemarExact } from "../../server/bench/stats/mcnemar";
import { promptOptimizationInputSchema } from "../../src/lib/api/schemas";
import { sha256 } from "../data/curation";
import { profileTowerModel, profileTowerRequest } from "./features";
import { runTowerHead } from "./head";
import { residualForModel, type PilotCheckpoint } from "./pilot-fit";
import { LOCAL_STUDY_DIRECTORY, readLocalStudy, type LocalStudyTask } from "./local-study-data";
import { PANEL_TAGS } from "./panel-policies";
import { PUBLIC_DEVELOPMENT_DIRECTORY, readPublicDevelopment, scorePublicDevelopment } from "./public-development";

const mode = process.argv[2] ?? "";
const OUT = "training/data/exports/routerlm-route-or-rewrite";
const ORIGIN = process.env.OLLAMA_ORIGIN ?? "http://127.0.0.1:11434";
const MODELS_DIR = process.env.OLLAMA_MODELS;
const SEED = 20261129;
const OPTIONS = { temperature: 0, num_ctx: 1_024, num_predict: 160, seed: SEED };
const EDITOR = "qwen3.5:2b";

if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(ORIGIN)) throw new Error("OLLAMA_ORIGIN must be a loopback origin.");

const previous = readPublicDevelopment(await readFile(join(PUBLIC_DEVELOPMENT_DIRECTORY, "development.json"), "utf8"));
const studyManifest = readLocalStudy(await readFile(join(LOCAL_STUDY_DIRECTORY, "dataset.json"), "utf8"), previous);
const tasks = studyManifest.tasks;
if (tasks.length !== 216) throw new Error(`Expected 216 study prompts, found ${tasks.length}.`);

const studyOutcomes = z.object({
  ollamaVersion: z.string(),
  models: z.array(z.object({ name: z.string(), digest: z.string(), details: z.object({ context_length: z.number().optional() }), capabilities: z.array(z.string()).optional() })),
}).parse(JSON.parse(await readFile(join(LOCAL_STUDY_DIRECTORY, "outcomes.json"), "utf8")));
const TAGS = studyOutcomes.models.map(({ name }) => name);
if (TAGS.join() !== PANEL_TAGS.join()) throw new Error("The study roster differs from the panel tags.");

async function ollama(path: "/api/tags" | "/api/version" | "/api/chat" | "/api/generate", body?: unknown): Promise<unknown> {
  const response = await fetch(ORIGIN + path, {
    redirect: "error", signal: AbortSignal.timeout(300_000),
    ...(body ? { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}),
  });
  if (!response.ok) throw new Error(`Ollama returned HTTP ${response.status} on ${path}.`);
  return response.json();
}

async function save(file: string, data: unknown) {
  await mkdir(OUT, { recursive: true });
  const path = join(OUT, file);
  await writeFile(path + ".part", JSON.stringify(data, null, 2) + "\n");
  await rename(path + ".part", path);
}

async function load<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(join(OUT, file), "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw error;
  }
}

/** The study recorded the registry's platform manifest digest. Ollama keeps it as a manifest layer. */
async function buildIdentity(only?: string) {
  const tags = z.object({ models: z.array(z.object({ name: z.string(), digest: z.string() })) })
    .parse(await ollama("/api/tags")).models;
  const version = z.object({ version: z.string() }).parse(await ollama("/api/version")).version;
  const builds = await Promise.all(studyOutcomes.models.filter(({ name }) => !only || name === only).map(async ({ name, digest }) => {
    const served = tags.find((row) => row.name === name);
    if (!served) throw new Error(`Missing model ${name} on ${ORIGIN}.`);
    let digests = [served.digest];
    if (MODELS_DIR) {
      const [repo, tag] = name.split(":");
      const manifest = JSON.parse(await readFile(join(MODELS_DIR, "manifests/registry.ollama.ai/library", repo!, tag!), "utf8")) as
        { layers: { digest: string }[] };
      digests = [...digests, ...manifest.layers.map(({ digest: layer }) => layer.replace("sha256:", ""))];
    }
    return { name, studyDigest: digest, servedDigest: served.digest, sameBuild: digests.includes(digest) };
  }));
  return { ollamaVersion: version, studyOllamaVersion: studyOutcomes.ollamaVersion, builds };
}

type Rewrite = {
  id: string; changed: boolean; source: string; prompt: string; clarifyingQuestion: string | null;
  notes: string[]; rewriteMs: number; answerLeak: boolean;
};

async function rewriteAll() {
  const identity = await buildIdentity(EDITOR);
  const editor = identity.builds.find(({ name }) => name === EDITOR);
  if (!editor?.sameBuild) throw new Error("The optimizer's editor model is not the study build.");
  const done = await load<Rewrite[]>("rewrites.json", []);
  const seen = new Set(done.map(({ id }) => id));
  const optimize = createOllamaPromptOptimizer({ baseUrl: ORIGIN + "/", timeoutMs: 120_000 });
  for (const task of tasks) {
    if (seen.has(task.id)) continue;
    const started = performance.now();
    const result = await optimize(promptOptimizationInputSchema.parse({ prompt: task.prompt }));
    // A clarifying question leaves the prompt as written: there is no user here to answer it.
    const prompt = result.clarifyingQuestion ? task.prompt : result.optimizedPrompt;
    const expected = task.scorer.kind === "numeric" ? String(task.scorer.expected) : null;
    const answerLeak = expected !== null && new RegExp(`(^|[^\\d.])${expected.replace(".", "\\.")}([^\\d]|$)`).test(prompt)
      && !new RegExp(`(^|[^\\d.])${expected.replace(".", "\\.")}([^\\d]|$)`).test(task.prompt);
    done.push({
      id: task.id, changed: prompt !== task.prompt, source: result.source, prompt,
      clarifyingQuestion: result.clarifyingQuestion, notes: result.notes, rewriteMs: performance.now() - started, answerLeak,
    });
    await save("rewrites.json", done);
    if (done.length % 24 === 0) console.error(`Rewrote ${done.length} of ${tasks.length}.`);
  }
  console.log(JSON.stringify({ rewrites: done.length, changed: done.filter(({ changed }) => changed).length }));
}

type Answer = { taskId: string; arm: "control" | "rewrite"; score: 0 | 1; elapsedMs: number; reused?: boolean };

async function answerAll() {
  const identity = await buildIdentity();
  await save("identity.json", identity);
  const rewrites = new Map((await load<Rewrite[]>("rewrites.json", [])).map((row) => [row.id, row]));
  if (rewrites.size !== tasks.length) throw new Error("Run the rewrite step first.");
  const replySchema = z.object({ model: z.string(), done: z.literal(true), message: z.object({ content: z.string() }) });
  for (const [index, model] of TAGS.entries()) {
    const file = `answers-${index}.json`;
    const shard = await load<{ model: string; servedDigest: string; answers: Answer[] }>(file,
      { model, servedDigest: identity.builds[index]!.servedDigest, answers: [] });
    if (shard.model !== model || shard.servedDigest !== identity.builds[index]!.servedDigest) throw new Error(`Shard ${file} belongs to another build.`);
    const seen = new Set(shard.answers.map(({ taskId, arm }) => `${taskId}/${arm}`));
    const run = async (task: LocalStudyTask, prompt: string) => {
      const started = performance.now();
      const reply = replySchema.parse(await ollama("/api/chat", {
        model, messages: [{ role: "user", content: prompt }], think: false, stream: false, keep_alive: "3m", options: OPTIONS,
      }));
      if (reply.model !== model) throw new Error("Ollama served a different model.");
      return { score: scorePublicDevelopment(task, reply.message.content), elapsedMs: performance.now() - started };
    };
    for (const task of tasks) {
      const rewrite = rewrites.get(task.id)!;
      if (!seen.has(`${task.id}/control`)) {
        shard.answers.push({ taskId: task.id, arm: "control", ...await run(task, task.prompt) });
        await save(file, shard);
      }
      if (!seen.has(`${task.id}/rewrite`)) {
        const control = shard.answers.find((row) => row.taskId === task.id && row.arm === "control")!;
        // Deterministic decoding: an unchanged prompt gets the control answer.
        shard.answers.push(rewrite.changed
          ? { taskId: task.id, arm: "rewrite", ...await run(task, rewrite.prompt) }
          : { taskId: task.id, arm: "rewrite", score: control.score, elapsedMs: 0, reused: true });
        await save(file, shard);
      }
    }
    await ollama("/api/generate", { model, keep_alive: 0 });
    console.error(`Answered ${model} (${index + 1} of ${TAGS.length}).`);
  }
}

async function studyScores(): Promise<Map<string, 0 | 1>> {
  const scores = new Map<string, 0 | 1>();
  for (const [index, model] of TAGS.entries()) {
    const shard = JSON.parse(await readFile(join(LOCAL_STUDY_DIRECTORY, `scores-${index}.json`), "utf8")) as
      { observations: { taskId: string; modelId: string; score: 0 | 1 }[] };
    for (const row of shard.observations) if (row.modelId === model) scores.set(`${row.taskId}/${model}`, row.score);
  }
  if (scores.size !== tasks.length * TAGS.length) throw new Error("The study score shards are incomplete.");
  return scores;
}

/** The study's new E5 head, ranking from the saved original-prompt embeddings. */
async function checkpointPicks(): Promise<Map<string, string>> {
  const [checkpointText, reportText, embeddingText] = await Promise.all([
    readFile(join(LOCAL_STUDY_DIRECTORY, "checkpoint.json"), "utf8"),
    readFile(join(LOCAL_STUDY_DIRECTORY, "report.json"), "utf8"),
    readFile(join(LOCAL_STUDY_DIRECTORY, "embeddings.json"), "utf8"),
  ]);
  const checkpoint = JSON.parse(checkpointText) as { fit: PilotCheckpoint };
  const report = JSON.parse(reportText) as { checkpointSha256: string; embeddingsSha256: string };
  if (sha256(JSON.stringify(checkpoint, null, 2) + "\n") !== report.checkpointSha256) throw new Error("The study checkpoint changed.");
  if (sha256(embeddingText) !== report.embeddingsSha256) throw new Error("The study embeddings changed.");
  const embedded = JSON.parse(embeddingText) as Record<string, number[]>;
  const profiles = studyOutcomes.models.map(({ details, capabilities }) => profileTowerModel({
    contextLength: details.context_length ?? 0, openWeights: true,
    modalities: { input: capabilities?.includes("vision") ? ["text", "image"] : ["text"], output: ["text"] },
  }, [{ status: "active", supportedParameters: capabilities?.includes("tools") ? ["tools"] : [] }]));
  const picks = new Map<string, string>();
  for (const task of tasks) {
    const query = [...embedded[task.id]!, ...profileTowerRequest({ messages: [{ role: "user", content: task.prompt }], max_tokens: OPTIONS.num_predict }).features];
    const logit = runTowerHead({
      query: TAGS.map(() => query), model: profiles, residual: TAGS.map((tag) => residualForModel(checkpoint.fit, tag)),
    }, checkpoint.fit.weights).logit;
    picks.set(task.id, TAGS.map((modelId, index) => ({ modelId, logit: logit[index]! }))
      .sort((a, b) => b.logit - a.logit || a.modelId.localeCompare(b.modelId))[0]!.modelId);
  }
  return picks;
}

async function compare() {
  const study = await studyScores();
  const rewrites = new Map((await load<Rewrite[]>("rewrites.json", [])).map((row) => [row.id, row]));
  const identity = await load<Awaited<ReturnType<typeof buildIdentity>> | null>("identity.json", null);
  const now = new Map<string, 0 | 1>();
  for (const [index, model] of TAGS.entries()) {
    const shard = await load<{ answers: Answer[] }>(`answers-${index}.json`, { answers: [] });
    for (const row of shard.answers) now.set(`${row.taskId}/${model}/${row.arm}`, row.score);
  }
  if (now.size !== tasks.length * TAGS.length * 2) throw new Error("Run the answer step to completion first.");
  const picks = await checkpointPicks();
  const score = (arm: "study" | "control" | "rewrite", id: string, model: string) =>
    arm === "study" ? study.get(`${id}/${model}`)! : now.get(`${id}/${model}/${arm}`)!;
  // Tie-break for "the best model": the train-split ranking of the study scores, as the fixed baseline uses.
  const trainOrder = [...TAGS].sort((a, b) => {
    const passes = (m: string) => tasks.filter((t) => t.split === "train" && study.get(`${t.id}/${m}`) === 1).length;
    return passes(b) - passes(a) || a.localeCompare(b);
  });
  const best = (arm: "study" | "control" | "rewrite", id: string) => trainOrder.find((m) => score(arm, id, m) === 1) ?? null;
  const passing = (arm: "study" | "control" | "rewrite", id: string) => TAGS.filter((m) => score(arm, id, m) === 1);

  const paired = (rows: { a: number; b: number }[]) => {
    const gained = rows.filter(({ a, b }) => b > a).length;
    const lost = rows.filter(({ a, b }) => a > b).length;
    return { gained, lost, net: gained - lost, mcnemarP: mcnemarExact(gained, lost) };
  };
  const summarize = (subset: LocalStudyTask[]) => {
    const ids = subset.map(({ id }) => id);
    const count = (fn: (id: string) => boolean) => ids.filter(fn).length;
    const oracle = (arm: "study" | "control" | "rewrite") => count((id) => passing(arm, id).length > 0);
    const router = (arm: "study" | "control" | "rewrite") => count((id) => score(arm, id, picks.get(id)!) === 1);
    return {
      prompts: ids.length,
      oracle: { study: oracle("study"), control: oracle("control"), rewrite: oracle("rewrite"),
        routeOrRewrite: count((id) => passing("control", id).length + passing("rewrite", id).length > 0) },
      checkpointFirstChoice: {
        study: router("study"), control: router("control"), rewrite: router("rewrite"),
        rewriteVsControl: paired(ids.map((id) => ({ a: score("control", id, picks.get(id)!), b: score("rewrite", id, picks.get(id)!) }))),
      },
      perModel: Object.fromEntries(TAGS.map((m) => [m, {
        study: count((id) => score("study", id, m) === 1), control: count((id) => score("control", id, m) === 1),
        rewrite: count((id) => score("rewrite", id, m) === 1),
        rewriteVsControl: paired(ids.map((id) => ({ a: score("control", id, m), b: score("rewrite", id, m) }))),
      }])),
      bestModel: {
        controlVsStudyChanged: count((id) => best("control", id) !== best("study", id)),
        rewriteVsControlChanged: count((id) => best("rewrite", id) !== best("control", id)),
        rewriteVsStudyChanged: count((id) => best("rewrite", id) !== best("study", id)),
        passingSetChangedRewriteVsControl: count((id) => passing("rewrite", id).join() !== passing("control", id).join()),
        checkpointPickStillBestAfterRewrite: count((id) => score("rewrite", id, picks.get(id)!) === 1 && score("control", id, picks.get(id)!) === 1),
      },
      cellsAgreeingControlVsStudy: ids.reduce((sum, id) => sum + TAGS.filter((m) => score("control", id, m) === score("study", id, m)).length, 0),
      cells: ids.length * TAGS.length,
    };
  };
  const all = [...rewrites.values()];
  const bySource = (source: string) => tasks.filter((t) => t.split === "development" && t.source === source);
  const report = {
    version: "routerlm-route-or-rewrite-v1", seed: SEED, decode: OPTIONS, editor: EDITOR, identity,
    datasetSha256: studyManifest.datasetSha256,
    rewrites: {
      total: all.length, changed: all.filter(({ changed }) => changed).length,
      byEditor: all.filter(({ source }) => source === "ollama").length,
      clarifyingQuestions: all.filter(({ clarifyingQuestion }) => clarifyingQuestion).length,
      answerLeaks: all.filter(({ answerLeak }) => answerLeak).length,
      rewriteSeconds: Math.round(all.reduce((sum, { rewriteMs }) => sum + rewriteMs, 0) / 1000),
    },
    heldOut: summarize(tasks.filter(({ split }) => split === "development")),
    heldOutBySource: Object.fromEntries(["gsm8k", "banking77", "squad"].map((s) => [s, summarize(bySource(s))])),
    train: summarize(tasks.filter(({ split }) => split === "train")),
    all: summarize(tasks),
    checkpointPicks: Object.fromEntries(TAGS.map((m) => [m, [...picks.values()].filter((p) => p === m).length])),
  };
  await save("report.json", report);
  console.log(JSON.stringify(report, null, 2));
}

switch (mode) {
  case "rewrite": await rewriteAll(); break;
  case "answer": await answerAll(); break;
  case "compare": await compare(); break;
  case "identity": console.log(JSON.stringify(await buildIdentity(), null, 2)); break;
  default: throw new Error("Expected rewrite, answer, compare or identity.");
}

