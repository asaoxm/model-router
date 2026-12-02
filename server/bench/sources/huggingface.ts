import { createRng } from "../../core/rng";
import { extractNumber } from "../scorers/numeric";
import type { TaskDraft } from "../core/factory";
import type { ScorerSpec, TaskCategory } from "../core/schemas";

/**
 * Hugging Face import is a sampling tool, not a bulk downloader. Only the
 * public dataset viewer host is allowed (SSRF rule), at most 100 rows per
 * request, at most 500 sampled tasks, with seeded offsets so a repeated import
 * is reproducible.
 *
 * Dataset ids, configs, splits and licenses were checked against the public
 * viewer and dataset cards on 2026-10-21. Re-verify before redistributing a
 * sampled suite; the license is stored and shown with every imported task set.
 */
export const HF_VIEWER_HOST = "https://datasets-server.huggingface.co";
export const HF_ROWS_PER_REQUEST = 100;
export const HF_MAX_SAMPLE = 500;

export interface HfEntry {
  key: string;
  name: string;
  dataset: string;
  config: string;
  split: string;
  category: TaskCategory;
  scorer: ScorerSpec;
  license: string;
  attribution: string;
}

export const HF_REGISTRY: readonly HfEntry[] = [
  {
    key: "gsm8k",
    name: "Grade-school math",
    dataset: "openai/gsm8k",
    config: "main",
    split: "test",
    category: "math",
    scorer: { kind: "numeric", tolerance: 0 },
    license: "MIT",
    attribution: "openai/gsm8k via the Hugging Face dataset viewer.",
  },
  {
    key: "mmlu",
    name: "Knowledge (MMLU)",
    dataset: "cais/mmlu",
    config: "all",
    split: "test",
    category: "knowledge",
    scorer: { kind: "choice" },
    license: "MIT",
    attribution: "cais/mmlu via the Hugging Face dataset viewer.",
  },
  {
    key: "arc",
    name: "Science questions",
    dataset: "allenai/ai2_arc",
    config: "ARC-Challenge",
    split: "test",
    category: "reasoning",
    scorer: { kind: "choice" },
    license: "CC BY-SA 4.0",
    attribution: "allenai/ai2_arc via the Hugging Face dataset viewer.",
  },
  {
    key: "humaneval",
    name: "Python functions",
    dataset: "openai/openai_humaneval",
    config: "openai_humaneval",
    split: "test",
    category: "code",
    scorer: { kind: "code-exec" },
    license: "MIT",
    attribution: "openai/openai_humaneval via the Hugging Face dataset viewer.",
  },
] as const;

export function registryEntry(key: string): HfEntry | null {
  return HF_REGISTRY.find((entry) => entry.key === key) ?? null;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface HfSampleResult {
  tasks: TaskDraft[];
  offsets: number[];
  requests: number;
  attribution: string;
  license: string;
  /** Set when the dataset could not be sampled at all. */
  error?: string;
}

export interface HfSampleOptions {
  entry: HfEntry;
  limit?: number;
  seed?: number;
  token?: string;
  fetchImpl?: FetchLike;
  /** Politeness delay between requests. Tests pass a no-op. */
  delay?: (ms: number) => Promise<void>;
}

export async function sampleHuggingFace(options: HfSampleOptions): Promise<HfSampleResult> {
  const limit = Math.min(Math.max(1, options.limit ?? 100), HF_MAX_SAMPLE);
  const seed = options.seed ?? 0;
  const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const delay = options.delay ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const offsets: number[] = [];
  let requests = 0;

  const fetchRows = async (offset: number, length: number) => {
    const url = new URL("/rows", HF_VIEWER_HOST);
    url.searchParams.set("dataset", options.entry.dataset);
    url.searchParams.set("config", options.entry.config);
    url.searchParams.set("split", options.entry.split);
    url.searchParams.set("offset", String(offset));
    url.searchParams.set("length", String(Math.min(HF_ROWS_PER_REQUEST, length)));
    if (!url.toString().startsWith(HF_VIEWER_HOST)) {
      throw new Error("Hugging Face import is limited to the dataset viewer host.");
    }
    requests++;
    const response = await fetchImpl(url.toString(), {
      headers: {
        Accept: "application/json",
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      },
    });
    if (!response.ok) {
      throw new Error(
        response.status === 401 || response.status === 403
          ? "This dataset is gated. Add a Hugging Face token in Settings to import it."
          : `The dataset viewer returned ${response.status}.`,
      );
    }
    return (await response.json()) as { rows?: { row_idx?: number; row?: Record<string, unknown> }[]; num_rows_total?: number };
  };

  try {
    // One probe learns the dataset size; the sample itself uses seeded offsets.
    const probe = await fetchRows(0, Math.min(HF_ROWS_PER_REQUEST, limit));
    const total = probe.num_rows_total ?? probe.rows?.length ?? 0;
    if (total === 0) {
      return { tasks: [], offsets: [], requests, attribution: options.entry.attribution, license: options.entry.license, error: "This dataset returned no rows." };
    }

    const rows = new Map<number, Record<string, unknown>>();
    for (const row of probe.rows ?? []) {
      if (row.row && typeof row.row_idx === "number") rows.set(row.row_idx, row.row);
    }
    offsets.push(0);

    const remaining = limit - rows.size;
    const chunkCount = Math.ceil(remaining / HF_ROWS_PER_REQUEST);
    if (chunkCount > 0) {
      const maxStart = Math.max(0, total - HF_ROWS_PER_REQUEST);
      const rng = createRng(seed);
      // Pick distinct pages from a fixed grid so sampled pages never overlap and
      // the requested number of rows is actually delivered.
      const slots = Math.floor(maxStart / HF_ROWS_PER_REQUEST) + 1;
      const chosen = new Set<number>();
      const available = Math.max(0, slots - 1);
      // Slot 0 is already in the probe, so sample from the remaining pages.
      while (chosen.size < Math.min(chunkCount, available)) chosen.add(rng.int(available) + 1);
      const ordered = [...chosen].sort((a, b) => a - b).map((slot) => slot * HF_ROWS_PER_REQUEST);
      for (const offset of ordered) {
        await delay(250);
        const page = await fetchRows(offset, HF_ROWS_PER_REQUEST);
        offsets.push(offset);
        for (const row of page.rows ?? []) {
          if (row.row && typeof row.row_idx === "number") rows.set(row.row_idx, row.row);
          if (rows.size >= limit) break;
        }
        if (rows.size >= limit) break;
      }
    }

    const tasks = [...rows.entries()]
      .sort(([a], [b]) => a - b)
      .slice(0, limit)
      .map(([, row]) => mapRow(options.entry, row))
      .filter((task): task is TaskDraft => task !== null)
      .map((task) => ({ ...task, meta: { ...task.meta, dataset: options.entry.dataset, license: options.entry.license } }));

    return {
      tasks,
      offsets,
      requests,
      attribution: options.entry.attribution,
      license: options.entry.license,
    };
  } catch (error) {
    return {
      tasks: [],
      offsets,
      requests,
      attribution: options.entry.attribution,
      license: options.entry.license,
      error: (error as Error).message,
    };
  }
}

function mapRow(entry: HfEntry, row: Record<string, unknown>): TaskDraft | null {
  switch (entry.key) {
    case "gsm8k": {
      const question = String(row.question ?? "");
      const answer = String(row.answer ?? "");
      const expected = extractNumber(answer);
      if (!question || expected === null) return null;
      return {
        messages: [{ role: "user", content: `${question}\nReply with the final number.` }],
        category: "math",
        scorer: { kind: "numeric", tolerance: 0 },
        expected,
        meta: { solution: answer },
      };
    }
    case "mmlu": {
      const question = String(row.question ?? "");
      const choices = Array.isArray(row.choices) ? row.choices.map(String) : [];
      const answer = Number(row.answer);
      if (!question || choices.length === 0 || !Number.isInteger(answer)) return null;
      return {
        messages: [{ role: "user", content: `${question}\n${formatChoices(choices)}\nAnswer with the letter.` }],
        category: "knowledge",
        scorer: { kind: "choice" },
        expected: String.fromCharCode(65 + answer),
        meta: { subject: row.subject },
      };
    }
    case "arc": {
      const question = String(row.question ?? "");
      const rawChoices = Array.isArray(row.choices) ? row.choices : [];
      const labels = rawChoices.map((choice) => String((choice as { label?: unknown }).label ?? ""));
      const texts = rawChoices.map((choice) => String((choice as { text?: unknown }).text ?? ""));
      const answerKey = String(row.answerKey ?? "");
      if (!question || texts.length === 0 || !answerKey) return null;
      return {
        messages: [
          {
            role: "user",
            content: `${question}\n${texts.map((text, index) => `(${labels[index] || String.fromCharCode(65 + index)}) ${text}`).join("\n")}\nAnswer with the letter.`,
          },
        ],
        category: "reasoning",
        scorer: { kind: "choice" },
        expected: answerKey,
      };
    }
    case "humaneval": {
      const prompt = String(row.prompt ?? "");
      if (!prompt) return null;
      return {
        messages: [{ role: "user", content: `Complete this Python function:\n\n${prompt}\nReply with the function only.` }],
        category: "code",
        scorer: { kind: "code-exec" },
        meta: { entryPoint: row.entry_point, test: row.test, canonicalSolution: row.canonical_solution },
      };
    }
    default:
      return null;
  }
}

function formatChoices(choices: readonly string[]): string {
  return choices.map((choice, index) => `(${String.fromCharCode(65 + index)}) ${choice}`).join("\n");
}
