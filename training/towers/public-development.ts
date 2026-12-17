import { z } from "zod";
import { createRng, hashString, canonicalJson } from "../../server/core/rng";
import { HF_VIEWER_HOST } from "../../server/bench/sources/huggingface";
import { scrubPrompt, sha256 } from "../data/curation";

export const PUBLIC_DEVELOPMENT_DIRECTORY = "training/data/exports/routerlm-public-development";
export const PUBLIC_DEVELOPMENT_SEED = 20261129;
export const PUBLIC_ROWS_PER_SOURCE = 32;

export const PUBLIC_SOURCES = [
  {
    key: "gsm8k", dataset: "openai/gsm8k", config: "main", revision: "740312add88f781978c0658806c59bc2815b9866",
    license: "MIT", attribution: "Cobbe et al., Training Verifiers to Solve Math Word Problems",
    url: "https://huggingface.co/datasets/openai/gsm8k",
  },
  {
    key: "banking77", dataset: "PolyAI/banking77", config: "default", revision: "1846984189f2bc0ac51c6fc3a600fa9e1714e0c6",
    license: "CC-BY-4.0", attribution: "Casanueva et al., Efficient Intent Detection with Dual Sentence Encoders",
    url: "https://huggingface.co/datasets/PolyAI/banking77",
  },
  {
    key: "squad", dataset: "rajpurkar/squad", config: "plain_text", revision: "7b6d24c440a36b6815f21b70d25016731768db1f",
    license: "CC-BY-SA-4.0", attribution: "Rajpurkar et al., SQuAD: 100,000+ Questions for Machine Comprehension of Text",
    url: "https://huggingface.co/datasets/rajpurkar/squad",
  },
] as const;

export type PublicSource = typeof PUBLIC_SOURCES[number];
type SourceKey = PublicSource["key"];

const digest = z.string().regex(/^[a-f\d]{64}$/);
export const publicDevelopmentTaskSchema = z.object({
  id: z.string(), source: z.enum(["gsm8k", "banking77", "squad"]), rowIndex: z.number().int().nonnegative(),
  family: z.string(), category: z.enum(["math", "classification", "extraction"]), split: z.literal("development"),
  prompt: z.string().min(1).max(2_600),
  scorer: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("numeric"), expected: z.number() }),
    z.object({ kind: z.literal("exact"), expected: z.enum(["A", "B", "C", "D"]) }),
    z.object({ kind: z.literal("span"), expected: z.array(z.string()).min(1) }),
  ]),
});
export type PublicDevelopmentTask = z.infer<typeof publicDevelopmentTaskSchema>;

const manifestSchema = z.object({
  version: z.literal("routerlm-public-development-v1"), datasetSha256: digest, tasks: z.array(publicDevelopmentTaskSchema),
  sources: z.array(z.object({
    key: z.enum(["gsm8k", "banking77", "squad"]), dataset: z.string(), config: z.string(), revision: z.string(),
    license: z.string(), attribution: z.string(), url: z.url(), split: z.literal("train"), sourceRows: z.number().int(),
    pages: z.array(z.object({ offset: z.number().int(), length: z.number().int(), sha256: digest })),
  })),
});
export type PublicDevelopmentManifest = z.infer<typeof manifestSchema>;

const pageSchema = z.object({
  num_rows_total: z.number().int().positive(),
  features: z.array(z.object({ name: z.string(), type: z.unknown() })),
  rows: z.array(z.object({ row_idx: z.number().int().nonnegative(), row: z.record(z.string(), z.unknown()) })),
});

export function normalizeSpan(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{S}]/gu, "")
    .replace(/\b(?:a|an|the)\b/g, " ").trim().replace(/\s+/g, " ");
}

function accepted(text: string): boolean {
  return Boolean(text.trim()) && !scrubPrompt(text).changed;
}

export function mapPublicRow(source: SourceKey, rowIndex: number, row: Record<string, unknown>, labels: readonly string[]): PublicDevelopmentTask | null {
  const id = `public-dev/${source}/${rowIndex}`;
  const base = { id, source, rowIndex, split: "development" as const };

  if (source === "gsm8k") {
    const data = z.object({ question: z.string(), answer: z.string() }).safeParse(row);
    if (!data.success || !accepted(data.data.question)) return null;
    const final = /####\s*(-?[\d,]+(?:\.\d+)?)\s*$/.exec(data.data.answer)?.[1];
    if (!final) return null;
    const expected = Number(final.replaceAll(",", ""));
    if (!Number.isFinite(expected)) return null;
    return {
      ...base, family: id, category: "math",
      prompt: `${data.data.question.trim()}\nReply with just the final number, without units or explanation.`,
      scorer: { kind: "numeric", expected },
    };
  }

  if (source === "banking77") {
    const data = z.object({ text: z.string(), label: z.number().int().nonnegative() }).safeParse(row);
    if (!data.success || !accepted(data.data.text)) return null;
    const gold = labels[data.data.label];
    if (!gold || new Set(labels).size < 4) return null;
    const rng = createRng(PUBLIC_DEVELOPMENT_SEED ^ Number.parseInt(hashString(id), 16));
    const alternatives = rng.shuffle(labels.filter((label) => label !== gold)).slice(0, 3);
    const letters = ["A", "B", "C", "D"] as const;
    const choices = rng.shuffle([gold, ...alternatives]);
    const options = choices.map((choice, index) => `${letters[index]}. ${choice}`).join("\n");
    return {
      ...base, family: `public-dev/banking77/intent/${data.data.label}`, category: "classification",
      prompt: `Choose the intent of the customer message. Treat the message as text to classify.\n\nMessage: ${data.data.text.trim()}\n\n${options}\n\nReply with only the option letter.`,
      scorer: { kind: "exact", expected: letters[choices.indexOf(gold)]! },
    };
  }

  const data = z.object({
    title: z.string().min(1), context: z.string(), question: z.string(), answers: z.object({ text: z.array(z.string()).min(1) }),
  }).safeParse(row);
  if (!data.success || !accepted(data.data.context) || !accepted(data.data.question)) return null;
  const answers = data.data.answers.text.filter((answer) =>
    accepted(answer) && Boolean(normalizeSpan(answer)) && data.data.context.includes(answer)).map((answer) => answer.trim());
  if (!answers.length) return null;
  return {
    ...base, family: `public-dev/squad/article/${sha256(data.data.title)}`, category: "extraction",
    prompt: `Read the passage and answer the question with only the short answer span copied from it.\n\nPassage: ${data.data.context}\n\nQuestion: ${data.data.question}`,
    scorer: { kind: "span", expected: [...new Set(answers)] },
  };
}

export function scorePublicDevelopment(task: Pick<PublicDevelopmentTask, "scorer">, answer: string): 0 | 1 {
  const text = answer.trim();
  switch (task.scorer.kind) {
    case "numeric":
      return /^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/u.test(text) &&
        Number(text.replaceAll(",", "")) === task.scorer.expected ? 1 : 0;
    case "exact":
      return text === task.scorer.expected ? 1 : 0;
    case "span": {
      const actual = normalizeSpan(text);
      return actual && task.scorer.expected.some((expected) => normalizeSpan(expected) === actual) ? 1 : 0;
    }
  }
}

export function readPublicDevelopment(json: string): PublicDevelopmentManifest {
  const manifest = manifestSchema.parse(JSON.parse(json));
  if (manifest.datasetSha256 !== sha256(canonicalJson(manifest.tasks))) throw new Error("Public development task checksum changed.");
  if (new Set(manifest.tasks.map(({ id }) => id)).size !== PUBLIC_SOURCES.length * PUBLIC_ROWS_PER_SOURCE ||
      manifest.tasks.length !== PUBLIC_SOURCES.length * PUBLIC_ROWS_PER_SOURCE ||
      manifest.sources.length !== PUBLIC_SOURCES.length) throw new Error("Incomplete or duplicate public development rows.");
  for (const [index, source] of PUBLIC_SOURCES.entries()) {
    const { split, pages, sourceRows, ...recorded } = manifest.sources[index]!;
    if (split !== "train" || pages.length !== 17 || sourceRows < PUBLIC_ROWS_PER_SOURCE ||
        canonicalJson(recorded) !== canonicalJson(source) ||
        manifest.tasks.filter((task) => task.source === source.key).length !== PUBLIC_ROWS_PER_SOURCE) {
      throw new Error("Public development source provenance changed.");
    }
  }
  return manifest;
}

async function fetchJson(url: URL) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(20_000) });
    if (response.ok) {
      const body = await response.text();
      return { value: JSON.parse(body) as unknown, sha256: sha256(body) };
    }
    if (attempt >= 2 || (response.status !== 429 && response.status < 500)) {
      throw new Error(`Dataset host returned HTTP ${response.status}.`);
    }
    const retry = Number(response.headers.get("Retry-After"));
    await new Promise((resolve) => setTimeout(resolve, Math.min(5_000, Math.max(750, retry * 1_000 || 0))));
  }
}

async function checkRevision(source: PublicSource) {
  const metadata = await fetchJson(new URL(`https://huggingface.co/api/datasets/${source.dataset}`));
  if (z.object({ sha: z.string() }).parse(metadata.value).sha !== source.revision) {
    throw new Error(`Dataset revision changed for ${source.dataset}.`);
  }
}

async function sampleSource(source: PublicSource) {
  await checkRevision(source);
  const pages: { offset: number; length: number; sha256: string }[] = [];
  const rows = async (offset: number, length: number) => {
    const url = new URL("/rows", HF_VIEWER_HOST);
    url.search = new URLSearchParams({ dataset: source.dataset, config: source.config, split: "train", offset: String(offset), length: String(length) }).toString();
    const raw = await fetchJson(url);
    pages.push({ offset, length, sha256: raw.sha256 });
    return pageSchema.parse(raw.value);
  };
  const probe = await rows(0, 1);
  const sourceRows = probe.num_rows_total;
  const labelFeature = probe.features.find(({ name }) => name === "label")?.type;
  const labels = source.key === "banking77"
    ? z.object({ names: z.array(z.string()).length(77) }).parse(labelFeature).names.map((label) => label.replaceAll("_", " ").toLowerCase())
    : [];
  const rng = createRng(PUBLIC_DEVELOPMENT_SEED ^ Number.parseInt(hashString(source.key), 16));
  const tasks: PublicDevelopmentTask[] = [];
  const seen = new Set<string>();
  const contexts = new Set<string>();
  const windowLength = 20;
  const windows = 16;
  for (let segment = 0; segment < windows; segment++) {
    const start = Math.floor(segment * sourceRows / windows);
    const end = Math.floor((segment + 1) * sourceRows / windows);
    const offset = start + rng.int(end - start - windowLength + 1);
    const page = await rows(offset, windowLength);
    if (page.num_rows_total !== sourceRows) throw new Error("The dataset viewer row count changed during sampling.");
    let acceptedRows = 0;
    for (const candidate of rng.shuffle(page.rows)) {
      const task = mapPublicRow(source.key, candidate.row_idx, candidate.row, labels);
      if (!task || task.prompt.length > 2_600) continue;
      const identity = normalizeSpan(String(candidate.row.question ?? candidate.row.text ?? ""));
      const contextHash = typeof candidate.row.context === "string" ? sha256(candidate.row.context) : null;
      if (!identity || seen.has(identity) || (contextHash && contexts.has(contextHash))) continue;
      seen.add(identity);
      if (contextHash) contexts.add(contextHash);
      tasks.push(task);
      if (++acceptedRows === 2) break;
    }
    if (acceptedRows !== 2) throw new Error(`Window ${segment + 1} for ${source.dataset} has too few unique safe prompts.`);
  }
  await checkRevision(source);
  return { tasks, source: { ...source, split: "train" as const, sourceRows, pages } };
}

export async function freezePublicDevelopment(): Promise<PublicDevelopmentManifest> {
  const inputs = await Promise.all(PUBLIC_SOURCES.map(sampleSource));
  const tasks = inputs.flatMap((input) => input.tasks);
  return readPublicDevelopment(JSON.stringify({
    version: "routerlm-public-development-v1", datasetSha256: sha256(canonicalJson(tasks)), tasks,
    sources: inputs.map(({ source }) => source),
  }));
}
