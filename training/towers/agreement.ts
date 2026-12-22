/**
 * Agreement pilot ("answer first, then choose"). Every one of the eight study builds
 * answers the 216 local-study prompts once with the study's decode settings, keeping
 * the final answer and Ollama's per-token logprobs. Voting, "stop when two agree"
 * escalation and confidence-gated cascades are then replayed offline from those
 * answers and compared with fixed Qwen3.5 4B and the study's E5 router.
 *
 * Tunable policies are chosen on the 144 train prompts only and reported on the
 * 72 held-out prompts. Raw answers stay in the ignored training/data/exports directory.
 *
 * The same frozen policies are then scored on a separate 528-prompt test set
 * (training/towers/test-set-data.ts), for a verdict 72 prompts cannot give.
 *
 *   tsx training/towers/agreement.ts freeze            # build the test set from the cached sources
 *   tsx training/towers/agreement.ts embedding-input   # pipe to pilot-encode.py > test-set embeddings.json
 *   OLLAMA_ORIGIN=http://127.0.0.1:11435 OLLAMA_MODELS=/path/to/models \
 *     tsx training/towers/agreement.ts answer [study|test] [control|work]
 *   tsx training/towers/agreement.ts compare [control|work]
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { pairedBootstrapCI } from "../../server/bench/stats/bootstrap";
import { mcnemarExact } from "../../server/bench/stats/mcnemar";
import { LOCAL_STUDY_DIRECTORY, readLocalStudy, type LocalStudyTask } from "./local-study-data";
import { PANEL_TAGS } from "./panel-policies";
import { normalizeSpan, PUBLIC_DEVELOPMENT_DIRECTORY, readPublicDevelopment, scorePublicDevelopment } from "./public-development";
import { studyCheckpointPicks, studyScores } from "./study-router";
import { freezeTestSet, readTestSet, TEST_SET_DIRECTORY } from "./test-set-data";
import { profileTowerRequest } from "./features";

const mode = process.argv[2] ?? "";
const OUT = "training/data/exports/routerlm-agreement";
const CONTROL = "training/data/exports/routerlm-route-or-rewrite";
const ORIGIN = process.env.OLLAMA_ORIGIN ?? "http://127.0.0.1:11434";
const MODELS_DIR = process.env.OLLAMA_MODELS;
const SEED = 20261129;
const OPTIONS = { temperature: 0, num_ctx: 1_024, num_predict: 160, seed: SEED };
/**
 * The maths re-run: GSM8K prompts get room to work the problem. "control" repeats the
 * original prompt and settings on today's runtime; "work" asks for steps and a final
 * "Answer:" line, with a larger context and token budget. Only GSM8K prompts run in these arms.
 */
const MATHS_ARMS = {
  control: { dir: "maths-control/", options: OPTIONS },
  work: { dir: "maths-work/", options: { ...OPTIONS, num_ctx: 2_048, num_predict: 1_024 } },
} as const;
type MathsArm = keyof typeof MATHS_ARMS;
const NUMBER_ONLY = "\nReply with just the final number, without units or explanation.";
const WORK_IT_OUT = "\nWork through the problem step by step. End with a final line of the form \"Answer: <number>\", giving just the number without units.";
function mathsPrompt(task: LocalStudyTask, arm: MathsArm): string {
  if (arm === "control") return task.prompt;
  if (!task.prompt.endsWith(NUMBER_ONLY)) throw new Error(`Unexpected GSM8K prompt ending for ${task.id}.`);
  return task.prompt.slice(0, -NUMBER_ONLY.length) + WORK_IT_OUT;
}
/** The number on the last "Answer:" line, else the last number in the reply. Commas are dropped. */
function finalNumber(text: string): string {
  const number = /-?\d[\d,]*(?:\.\d+)?/gu;
  const answers = [...text.matchAll(/answer\s*[:：]\s*[*$\\(\s]*(-?\d[\d,]*(?:\.\d+)?)/giu)].map((match) => match[1]!);
  const picked = answers.at(-1) ?? [...text.matchAll(number)].map(([match]) => match).at(-1) ?? "";
  return picked.replaceAll(",", "").replace(/\.$/u, "");
}
const BASELINE = "qwen3.5:4b-q4_K_M";
/** Parameter count in billions: the cost proxy and the escalation order. */
const PARAMS_B: Record<string, number> = {
  "granite4:350m": 0.35, "qwen3.5:0.8b": 0.8, "qwen3.5:2b": 2, "ministral-3:3b": 3,
  "phi4-mini:3.8b": 3.8, "qwen3.5:4b-q4_K_M": 4, "qwen2.5-coder:7b": 7.6, "mistral:7b-instruct-v0.3-q4_K_M": 7.2,
};
/** "The 4B or larger": every model at 3.8B parameters or more. */
const LARGE_B = 3.8;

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
if (TAGS.some((tag) => PARAMS_B[tag] === undefined)) throw new Error("Every model needs a parameter count.");
const BY_SIZE = [...TAGS].sort((a, b) => PARAMS_B[a]! - PARAMS_B[b]!);

async function readTestTasks(): Promise<LocalStudyTask[]> {
  const text = await readFile(join(TEST_SET_DIRECTORY, "dataset.json"), "utf8");
  return readTestSet(text, previous, studyManifest).tasks;
}
const SETS = { study: "", test: "test/" } as const;
type SetName = keyof typeof SETS;

async function ollama(path: "/api/tags" | "/api/version" | "/api/chat" | "/api/generate", body?: unknown): Promise<unknown> {
  const response = await fetch(ORIGIN + path, {
    redirect: "error", signal: AbortSignal.timeout(300_000),
    ...(body ? { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}),
  });
  if (!response.ok) throw new Error(`Ollama returned HTTP ${response.status} on ${path}.`);
  return response.json();
}

async function save(file: string, data: unknown, directory = OUT) {
  const path = join(directory, file);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path + ".part", JSON.stringify(data, null, 2) + "\n");
  await rename(path + ".part", path);
}

async function load<T>(directory: string, file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(join(directory, file), "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw error;
  }
}

/** The study recorded the registry's platform manifest digest. Ollama keeps it as a manifest layer. */
async function buildIdentity() {
  const tags = z.object({ models: z.array(z.object({ name: z.string(), digest: z.string() })) })
    .parse(await ollama("/api/tags")).models;
  const version = z.object({ version: z.string() }).parse(await ollama("/api/version")).version;
  const builds = await Promise.all(studyOutcomes.models.map(async ({ name, digest }) => {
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
  if (builds.some(({ sameBuild }) => !sameBuild)) throw new Error("A served model is not the study build.");
  return { ollamaVersion: version, studyOllamaVersion: studyOutcomes.ollamaVersion, builds };
}

type Answer = {
  taskId: string; text: string; score: 0 | 1; elapsedMs: number; computeMs: number;
  tokens: number; logprobs: number[];
  /** Maths work arm: the number taken from the reply, which is what gets scored. */
  final?: string;
};
type Shard = { model: string; servedDigest: string; answers: Answer[] };

async function answerAll(set: SetName, arm?: MathsArm) {
  const identity = await buildIdentity();
  const prefix = SETS[set] + (arm ? MATHS_ARMS[arm].dir : "");
  await save(`${prefix}identity.json`, identity);
  const setTasks = (set === "study" ? tasks : await readTestTasks()).filter((task) => !arm || task.source === "gsm8k");
  const options = arm ? MATHS_ARMS[arm].options : OPTIONS;
  const replySchema = z.object({
    model: z.string(), done: z.literal(true), message: z.object({ content: z.string() }),
    logprobs: z.array(z.object({ logprob: z.number() })).nullish(),
    total_duration: z.number(), load_duration: z.number().optional(), eval_count: z.number().optional(),
  });
  for (const [index, model] of TAGS.entries()) {
    const file = `${prefix}answers-${index}.json`;
    const servedDigest = identity.builds[index]!.servedDigest;
    const shard = await load<Shard>(OUT, file, { model, servedDigest, answers: [] });
    if (shard.model !== model || shard.servedDigest !== servedDigest) throw new Error(`Shard ${file} belongs to another build.`);
    const seen = new Set(shard.answers.map(({ taskId }) => taskId));
    for (const task of setTasks) {
      if (seen.has(task.id)) continue;
      const started = performance.now();
      const reply = replySchema.parse(await ollama("/api/chat", {
        model, messages: [{ role: "user", content: arm ? mathsPrompt(task, arm) : task.prompt }], think: false, stream: false,
        keep_alive: "3m", logprobs: true, options,
      }));
      if (reply.model !== model) throw new Error("Ollama served a different model.");
      const final = arm === "work" ? finalNumber(reply.message.content) : undefined;
      shard.answers.push({
        taskId: task.id, text: reply.message.content, score: scorePublicDevelopment(task, final ?? reply.message.content),
        ...final === undefined ? {} : { final },
        elapsedMs: performance.now() - started, computeMs: (reply.total_duration - (reply.load_duration ?? 0)) / 1e6,
        tokens: reply.eval_count ?? 0, logprobs: (reply.logprobs ?? []).map(({ logprob }) => logprob),
      });
      if (shard.answers.length % 24 === 0) await save(file, shard);
    }
    await save(file, shard);
    await ollama("/api/generate", { model, keep_alive: 0 });
    console.error(`Answered ${model} (${index + 1} of ${TAGS.length}).`);
  }
}

/** What two answers must share to count as agreeing: the form the task's scorer compares. */
function answerKey(task: LocalStudyTask, text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  switch (task.scorer.kind) {
    case "numeric":
      return /^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/u.test(trimmed)
        ? `n:${Number(trimmed.replaceAll(",", ""))}` : `t:${trimmed.toLowerCase().replace(/\s+/gu, " ")}`;
    case "exact":
      return trimmed;
    case "span":
      return normalizeSpan(trimmed) || null;
  }
}

type Cell = { key: string | null; score: 0 | 1; confidence: number; computeMs: number };
/** A policy's choice for one prompt: which model's answer it returns, and which models it ran. */
type Decision = { answer: string; called: string[] };
type Policy = { name: string; family: string; selectedOn: "fixed" | "train"; note: string; decide: (id: string) => Decision };

async function compare(arm?: MathsArm) {
  const identity = await load<unknown>(OUT, "identity.json", null);
  const testIdentity = await load<unknown>(OUT, "test/identity.json", null);
  const testTasks = await readTestTasks();
  const cells = new Map<string, Cell>();
  const byId = new Map([...tasks, ...testTasks].map((task) => [task.id, task]));
  for (const [index, model] of TAGS.entries()) {
    const shard = await load<Shard>(OUT, `answers-${index}.json`, { model, servedDigest: "", answers: [] });
    const testShard = await load<Shard>(OUT, `test/answers-${index}.json`, { model, servedDigest: "", answers: [] });
    for (const row of [...shard.answers, ...testShard.answers]) {
      const task = byId.get(row.taskId)!;
      const confidence = row.logprobs.length ? row.logprobs.reduce((sum, value) => sum + value, 0) / row.logprobs.length : -Infinity;
      cells.set(`${row.taskId}/${model}`, { key: answerKey(task, row.text), score: row.score, confidence, computeMs: row.computeMs });
    }
  }
  if (cells.size !== (tasks.length + testTasks.length) * TAGS.length) throw new Error("Run both answer steps to completion first.");
  const cell = (id: string, model: string) => cells.get(`${id}/${model}`)!;

  // Same runtime, same builds, logprobs on: the scores should match the rewrite pilot's control arm.
  let controlCells = 0;
  let controlAgree = 0;
  for (const [index, model] of TAGS.entries()) {
    const shard = await load<{ answers: { taskId: string; arm: string; score: 0 | 1 }[] }>(CONTROL, `answers-${index}.json`, { answers: [] });
    for (const row of shard.answers.filter(({ arm }) => arm === "control")) {
      controlCells++;
      if (cell(row.taskId, model).score === row.score) controlAgree++;
    }
  }
  const study = await studyScores(tasks, TAGS);
  const studyAgree = tasks.reduce((sum, { id }) => sum + TAGS.filter((m) => study.get(`${id}/${m}`) === cell(id, m).score).length, 0);
  // A maths arm replaces every GSM8K cell, in the study and the test set, with that arm's answer.
  let mathsCheck: { cells: number; sameScore: number; sameText: number } | null = null;
  if (arm) {
    mathsCheck = { cells: 0, sameScore: 0, sameText: 0 };
    const gsm8k = [...byId.values()].filter(({ source }) => source === "gsm8k").length;
    for (const [index, model] of TAGS.entries()) {
      const base = new Map([...(await load<Shard>(OUT, `answers-${index}.json`, { model, servedDigest: "", answers: [] })).answers,
        ...(await load<Shard>(OUT, `test/answers-${index}.json`, { model, servedDigest: "", answers: [] })).answers].map((row) => [row.taskId, row]));
      const rows = [
        ...(await load<Shard>(OUT, `${MATHS_ARMS[arm].dir}answers-${index}.json`, { model, servedDigest: "", answers: [] })).answers,
        ...(await load<Shard>(OUT, `test/${MATHS_ARMS[arm].dir}answers-${index}.json`, { model, servedDigest: "", answers: [] })).answers,
      ];
      if (rows.length !== gsm8k) throw new Error(`Run the ${arm} arm to completion first.`);
      for (const row of rows) {
        const task = byId.get(row.taskId)!;
        const confidence = row.logprobs.length ? row.logprobs.reduce((sum, value) => sum + value, 0) / row.logprobs.length : -Infinity;
        cells.set(`${row.taskId}/${model}`, { key: answerKey(task, row.final ?? row.text), score: row.score, confidence, computeMs: row.computeMs });
        mathsCheck.cells++;
        if (base.get(row.taskId)!.score === row.score) mathsCheck.sameScore++;
        if (base.get(row.taskId)!.text === row.text) mathsCheck.sameText++;
      }
    }
  }

  const picks = await studyCheckpointPicks(tasks, studyOutcomes.models, OPTIONS.num_predict);
  const testEmbeddings = JSON.parse(await readFile(join(TEST_SET_DIRECTORY, "embeddings.json"), "utf8")) as Record<string, number[]>;
  for (const [id, pick] of await studyCheckpointPicks(testTasks, studyOutcomes.models, OPTIONS.num_predict, testEmbeddings)) picks.set(id, pick);

  const train = tasks.filter(({ split }) => split === "train");
  const heldOut = tasks.filter(({ split }) => split === "development");
  const trainCorrect = (m: string) => train.filter(({ id }) => cell(id, m).score === 1).length;
  /** Tie-break order: train accuracy, then the smaller model. Fixed before any held-out prompt is looked at. */
  const RANK = [...TAGS].sort((a, b) => trainCorrect(b) - trainCorrect(a) || PARAMS_B[a]! - PARAMS_B[b]!);
  const bestOf = (models: readonly string[]) => [...models].sort((a, b) => RANK.indexOf(a) - RANK.indexOf(b))[0]!;

  /** Plurality vote; a tie goes to the group holding the best-ranked model. Empty answers abstain. */
  const vote = (id: string, models: readonly string[]): string => {
    const groups = new Map<string, string[]>();
    for (const m of models) {
      const key = cell(id, m).key;
      if (key !== null) groups.set(key, [...groups.get(key) ?? [], m]);
    }
    const ranked = [...groups.values()].sort((a, b) => b.length - a.length || RANK.indexOf(bestOf(a)) - RANK.indexOf(bestOf(b)));
    return ranked[0] ? bestOf(ranked[0]) : bestOf(models);
  };
  /** Call models in order; stop once `need` answers agree, or a model clears its confidence bar. */
  const escalate = (id: string, chain: readonly string[], need: number, confident?: Map<string, number>): Decision => {
    const called: string[] = [];
    const groups = new Map<string, string[]>();
    for (const m of chain) {
      called.push(m);
      const { key, confidence } = cell(id, m);
      const bar = confident?.get(m);
      if (bar !== undefined && key !== null && confidence >= bar) return { answer: m, called };
      if (key === null) continue;
      const group = [...groups.get(key) ?? [], m];
      groups.set(key, group);
      if (need > 0 && group.length >= need) return { answer: bestOf(group), called };
    }
    // Nobody agreed: the last model in the chain has the final word.
    return { answer: chain.at(-1)!, called };
  };

  /** Per model, the lowest confidence bar at which its accepted train answers stay at least `precision` correct. */
  const confidenceBars = (models: readonly string[], precision: number) => {
    const bars = new Map<string, number>();
    for (const m of models) {
      const rows = train.map(({ id }) => cell(id, m)).filter(({ key }) => key !== null).sort((a, b) => b.confidence - a.confidence);
      let correct = 0;
      for (const [index, row] of rows.entries()) {
        correct += row.score;
        // Only cut between distinct confidence values, so the bar admits exactly these rows.
        if (correct / (index + 1) >= precision && rows[index + 1]?.confidence !== row.confidence) bars.set(m, row.confidence);
      }
    }
    return bars;
  };

  const measure = (policy: Policy, subset: readonly LocalStudyTask[]) => {
    const decisions = subset.map(({ id }) => ({ id, ...policy.decide(id) }));
    const correct = decisions.filter(({ id, answer }) => cell(id, answer).score === 1).length;
    return {
      correct, prompts: subset.length,
      baselineCalls: decisions.filter(({ called }) => called.includes(BASELINE)).length,
      largeCalls: decisions.filter(({ called }) => called.some((m) => PARAMS_B[m]! >= LARGE_B)).length,
      meanCalls: decisions.reduce((sum, { called }) => sum + called.length, 0) / subset.length,
      meanParamsB: decisions.reduce((sum, { called }) => sum + called.reduce((s, m) => s + PARAMS_B[m]!, 0), 0) / subset.length,
      /** Warm compute per prompt if the called models run one after another. */
      meanComputeSeconds: decisions.reduce((sum, { id, called }) => sum + called.reduce((s, m) => s + cell(id, m).computeMs, 0), 0) / subset.length / 1000,
      decisions,
    };
  };
  const fixed = (m: string): Policy => ({ name: `fixed ${m}`, family: "fixed", selectedOn: "fixed", note: "One model on every prompt.", decide: () => ({ answer: m, called: [m] }) });
  const baselineTrain = measure(fixed(BASELINE), train).correct;

  /** Train-time selection: best train accuracy, and the cheapest policy that keeps the 4B's train accuracy. */
  const select = (family: string, candidates: Policy[]): Policy[] => {
    const scored = candidates.map((policy) => ({ policy, ...measure(policy, train) }));
    const accurate = [...scored].sort((a, b) => b.correct - a.correct || a.largeCalls - b.largeCalls || a.meanParamsB - b.meanParamsB)[0]!;
    const frugal = scored.filter(({ correct }) => correct >= baselineTrain)
      .sort((a, b) => a.largeCalls - b.largeCalls || a.meanParamsB - b.meanParamsB || b.correct - a.correct)[0];
    return [
      { ...accurate.policy, name: `${family} (most accurate on train): ${accurate.policy.name}`, family, selectedOn: "train" },
      ...frugal && frugal.policy !== accurate.policy
        ? [{ ...frugal.policy, name: `${family} (cheapest at the 4B's train accuracy): ${frugal.policy.name}`, family, selectedOn: "train" as const }]
        : [],
    ];
  };
  /** Every ordered-by-size subset of at least `min` models. */
  const chains = (min: number) => {
    const out: string[][] = [];
    for (let mask = 1; mask < 1 << BY_SIZE.length; mask++) {
      const chain = BY_SIZE.filter((_, index) => mask & (1 << index));
      if (chain.length >= min) out.push(chain);
    }
    return out;
  };
  const short = (m: string) => m.replace(/-instruct-v0\.3-q4_K_M|-q4_K_M/u, "");
  const PRECISIONS = [0.6, 0.7, 0.8, 0.85, 0.9, 0.95, 1];
  const upTo4B = BY_SIZE.slice(0, BY_SIZE.indexOf(BASELINE) + 1);

  const policies: Policy[] = [
    ...TAGS.map(fixed),
    { name: "E5 router (study checkpoint)", family: "router", selectedOn: "fixed", note: "The study's first choice from the original-prompt embedding.",
      decide: (id) => ({ answer: picks.get(id)!, called: [picks.get(id)!] }) },
    { name: "Majority vote, all eight", family: "vote", selectedOn: "fixed", note: "Plurality of all eight answers; ties go to the best train model.",
      decide: (id) => ({ answer: vote(id, TAGS), called: [...TAGS] }) },
    { name: "Majority vote, top three on train", family: "vote", selectedOn: "train", note: `Plurality of ${RANK.slice(0, 3).map(short).join(", ")}.`,
      decide: (id) => ({ answer: vote(id, RANK.slice(0, 3)), called: RANK.slice(0, 3) }) },
    { name: "Majority vote, top five on train", family: "vote", selectedOn: "train", note: `Plurality of ${RANK.slice(0, 5).map(short).join(", ")}.`,
      decide: (id) => ({ answer: vote(id, RANK.slice(0, 5)), called: RANK.slice(0, 5) }) },
    { name: "Two agree, all eight smallest first", family: "agree", selectedOn: "fixed", note: `Order ${BY_SIZE.map(short).join(" → ")}; no agreement → the last model's answer.`,
      decide: (id) => escalate(id, BY_SIZE, 2) },
    { name: "Two agree, smallest first up to the 4B", family: "agree", selectedOn: "fixed", note: `Order ${upTo4B.map(short).join(" → ")}; no agreement → the 4B's answer.`,
      decide: (id) => escalate(id, upTo4B, 2) },
    ...select("Two agree", chains(2).map((chain) => ({
      name: chain.map(short).join(" → "), family: "agree", selectedOn: "train" as const,
      note: "Models in size order, chosen on train; no agreement → the last model's answer.",
      decide: (id: string) => escalate(id, chain, 2),
    }))),
    ...select("Confident or two agree", PRECISIONS.flatMap((precision) => {
      const bars = confidenceBars(upTo4B.slice(0, -1), precision);
      return [{
        name: `bar at ${precision * 100}% train precision`, family: "confident", selectedOn: "train" as const,
        note: `Order ${upTo4B.map(short).join(" → ")}; stop when a model's mean token logprob clears its bar or two agree; else the 4B.`,
        decide: (id: string) => escalate(id, upTo4B, 2, bars),
      }];
    })),
    ...select("Confident only", PRECISIONS.map((precision) => {
      const bars = confidenceBars(upTo4B.slice(0, -1), precision);
      return {
        name: `bar at ${precision * 100}% train precision`, family: "confident", selectedOn: "train" as const,
        note: `Order ${upTo4B.map(short).join(" → ")}; stop when a model's mean token logprob clears its bar; else the 4B.`,
        decide: (id: string) => escalate(id, upTo4B, 0, bars),
      };
    })),
  ];

  const baselineHeld = measure(fixed(BASELINE), heldOut);
  const routerPolicy = policies.find(({ family }) => family === "router")!;
  const routerHeld = measure(routerPolicy, heldOut);
  const paired = (a: ReturnType<typeof measure>, b: ReturnType<typeof measure>) => {
    const rows = a.decisions.map((row, index) => ({
      a: cell(row.id, row.answer).score as number, b: cell(b.decisions[index]!.id, b.decisions[index]!.answer).score as number,
    }));
    const gained = rows.filter(({ a: x, b: y }) => x > y).length;
    const lost = rows.filter(({ a: x, b: y }) => y > x).length;
    const ci = pairedBootstrapCI(rows, { seed: SEED, resamples: 10_000 })!;
    return {
      gained, lost, deltaPoints: (100 * (gained - lost)) / rows.length, mcnemarP: mcnemarExact(gained, lost),
      ci95Points: [Math.round(1000 * ci.interval.low) / 10, Math.round(1000 * ci.interval.high) / 10],
    };
  };
  const passes = (result: ReturnType<typeof measure>, baseline: ReturnType<typeof measure>) =>
    paired(result, baseline).deltaPoints >= 4 || (result.correct >= baseline.correct && result.largeCalls < result.prompts / 2);
  const strip = ({ decisions: _decisions, ...summary }: ReturnType<typeof measure>) => summary;
  const baselineTest = measure(fixed(BASELINE), testTasks);
  const routerTest = measure(routerPolicy, testTasks);
  const testBySource = (source: string) => testTasks.filter((task) => task.source === source);
  const results = policies.map((policy) => {
    const held = measure(policy, heldOut);
    const test = measure(policy, testTasks);
    return {
      name: policy.name, family: policy.family, selectedOn: policy.selectedOn, note: policy.note,
      heldOut: strip(held), train: strip(measure(policy, train)),
      vsFixed4B: paired(held, baselineHeld), vsRouter: paired(held, routerHeld), go: passes(held, baselineHeld),
      test: strip(test), testVsFixed4B: paired(test, baselineTest), testVsRouter: paired(test, routerTest), testGo: passes(test, baselineTest),
      testBySource: Object.fromEntries(["gsm8k", "banking77", "squad"].map((source) => {
        const subset = testBySource(source);
        const result = measure(policy, subset);
        return [source, { correct: result.correct, prompts: result.prompts, largeCalls: result.largeCalls, vsFixed4B: paired(result, measure(fixed(BASELINE), subset)) }];
      })),
    };
  });
  /** Cost against accuracy on the test set: policies no other policy beats on both mean parameters run and accuracy. */
  const frontier = results.filter((a) => !results.some((b) =>
    b.test.meanParamsB <= a.test.meanParamsB && b.test.correct >= a.test.correct &&
    (b.test.meanParamsB < a.test.meanParamsB || b.test.correct > a.test.correct))).map(({ name }) => name);

  // How often the first two-way agreement in size order is right, by how far up the chain it came.
  const agreementPrecision = BY_SIZE.map((m) => {
    const rows = heldOut.map(({ id }) => escalate(id, BY_SIZE, 2)).map((d, index) => ({ ...d, id: heldOut[index]!.id }))
      .filter(({ called }) => called.at(-1) === m);
    return { stoppedAt: m, prompts: rows.length, correct: rows.filter(({ id, answer }) => cell(id, answer).score === 1).length };
  });

  const report = {
    version: "routerlm-agreement-v2", mathsArm: arm ?? null, mathsCheck, seed: SEED, decode: OPTIONS, identity, datasetSha256: studyManifest.datasetSha256,
    paramsB: PARAMS_B, largeAtOrAboveB: LARGE_B, trainRank: RANK,
    consistency: { controlCells, controlAgree, studyCells: tasks.length * TAGS.length, studyAgree },
    withLogprobs: TAGS.map((m) => ({ model: m, answersWithLogprobs: tasks.filter(({ id }) => cell(id, m).confidence > -Infinity).length })),
    oracle: {
      heldOut: heldOut.filter(({ id }) => TAGS.some((m) => cell(id, m).score === 1)).length,
      test: testTasks.filter(({ id }) => TAGS.some((m) => cell(id, m).score === 1)).length,
    },
    testSet: { identity: testIdentity, prompts: testTasks.length, withLogprobs: TAGS.map((m) => testTasks.filter(({ id }) => cell(id, m).confidence > -Infinity).length) },
    testAgreementPrecision: BY_SIZE.map((m) => {
      const rows = testTasks.map(({ id }) => ({ id, ...escalate(id, BY_SIZE, 2) })).filter(({ called }) => called.at(-1) === m);
      return { stoppedAt: m, prompts: rows.length, correct: rows.filter(({ id, answer }) => cell(id, answer).score === 1).length };
    }),
    frontier,
    goRule: "Beats fixed Qwen3.5 4B by 4 points or more on held-out, or matches it while running a 3.8B-or-larger model on fewer than half the prompts.",
    agreementPrecision, results,
  };
  await save(arm ? `report-maths-${arm}.json` : "report.json", report);
  console.log(JSON.stringify(results.map(({ name, heldOut: h, vsFixed4B: v, go, test: t, testVsFixed4B: tv, testGo }) => ({
    name, held: h.correct, heldDelta: +v.deltaPoints.toFixed(1), go,
    test: t.correct, testDelta: +tv.deltaPoints.toFixed(1), p: +tv.mcnemarP.toFixed(4), ci: tv.ci95Points,
    baselineCalls: t.baselineCalls, largeCalls: t.largeCalls, paramsB: +t.meanParamsB.toFixed(2), testGo,
  }))));
}

switch (mode) {
  case "freeze": {
    const manifest = await freezeTestSet(previous, studyManifest);
    await save("dataset.json", manifest, TEST_SET_DIRECTORY);
    console.log(JSON.stringify({ prompts: manifest.tasks.length, datasetSha256: manifest.datasetSha256 }));
    break;
  }
  case "embedding-input":
    // The study encoder's input: the request profile's head and tail text, as pilot.ts writes it.
    console.log(JSON.stringify((await readTestTasks()).map((task) => {
      const { headText, tailText } = profileTowerRequest({ messages: [{ role: "user", content: task.prompt }], max_tokens: OPTIONS.num_predict });
      return { id: task.id, text: [headText, tailText].filter(Boolean).join("\n") };
    })));
    break;
  case "answer": {
    const arm = process.argv[4];
    if (arm !== undefined && arm !== "control" && arm !== "work") throw new Error("Expected the arm control or work.");
    await answerAll(process.argv[3] === "test" ? "test" : "study", arm);
    break;
  }
  case "compare": {
    const arm = process.argv[3];
    if (arm !== undefined && arm !== "control" && arm !== "work") throw new Error("Expected the arm control or work.");
    await compare(arm);
    break;
  }
  default: throw new Error("Expected freeze, embedding-input, answer or compare.");
}
