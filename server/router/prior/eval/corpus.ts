import { z } from "zod";
import { CATEGORIES, type Category } from "../../../research/types";
import type { TaskType } from "../../classify";

/**
 * Versioned evaluation corpus. Prompts are fixtures, not traffic: they contain
 * no secrets, no user data and no prompt logging. `category` is the capability
 * bucket used for labels; `taskType` is the task the query is scored as.
 *
 * `padTokens` exists so a long-context prompt stays readable in the file: the
 * loader appends deterministic filler until the request is genuinely long. It
 * is a fixture mechanism, not a request feature.
 */

export const CORPUS_VERSION = "router-prompts.v1";

const categorySchema = z.enum(CATEGORIES);
const taskTypeSchema = z.enum(["code", "math", "reasoning", "knowledge", "summarization", "general"]);

export const evalPromptSchema = z.object({
  id: z.string().min(1),
  category: categorySchema,
  taskType: taskTypeSchema,
  text: z.string().min(1),
  hasTools: z.boolean().optional(),
  hasImages: z.boolean().optional(),
  hasJsonSchema: z.boolean().optional(),
  padTokens: z.number().int().min(1_000).max(500_000).optional(),
  /** Marker: this prompt is expected to route through the hard gates. */
  gates: z.boolean(),
});

export type EvalPrompt = z.infer<typeof evalPromptSchema>;

export function parseCorpus(text: string): EvalPrompt[] {
  const prompts: EvalPrompt[] = [];
  const seen = new Set<string>();
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!.trim();
    if (!line) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch (error) {
      throw new Error(`Corpus line ${index + 1} is not valid JSON: ${(error as Error).message}`);
    }
    const parsed = evalPromptSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new Error(`Corpus line ${index + 1} is invalid at ${issue?.path.join(".") || "root"}: ${issue?.message ?? "unknown"}`);
    }
    if (seen.has(parsed.data.id)) throw new Error(`Corpus line ${index + 1} repeats id "${parsed.data.id}".`);
    seen.add(parsed.data.id);
    prompts.push(parsed.data);
  }
  return prompts;
}

export function categoryCoverage(prompts: readonly EvalPrompt[]): Record<Category, number> {
  const counts = Object.fromEntries(CATEGORIES.map((category) => [category, 0])) as Record<Category, number>;
  for (const prompt of prompts) counts[prompt.category]++;
  return counts;
}

/**
 * Expand `padTokens` deterministically. " context" is roughly two tokens under
 * `estimate-v2`, so the result lands near the requested length without relying
 * on a byte count that would drift with the estimator.
 */
export function evaluationText(prompt: EvalPrompt): string {
  if (!prompt.padTokens) return prompt.text;
  const repeats = Math.ceil(prompt.padTokens / 2);
  return `${prompt.text}${" context".repeat(repeats)}`;
}

export type { TaskType };
