/**
 * Predicts, for one prompt and any model with a known or estimated ability, the chance of a
 * right answer and the number of output tokens. The weights describe prompts, never models,
 * so a model released tomorrow needs no retraining.
 *
 * Portable and pure: the same prompt, facts and artifact give the same numbers.
 */
import { z } from "zod";
import { TERM_BUCKETS, promptTerms } from "./terms";
import type { Ability } from "./ability";

const linearSchema = z.object({
  bias: z.number(),
  /** One weight per hashed term, then the shape measures. */
  weights: z.array(z.number()).length(TERM_BUCKETS + 4),
});
const kindSchema = z.object({
  /** Average pass rate of the panel's models of this kind. */
  pass: linearSchema,
  /** Average log(1 + output tokens). */
  tokens: linearSchema,
  /** Turns exp(average log) into a mean count, including how much models of one kind differ. */
  tokenFactor: z.number().positive(),
  /** Applied to the average log first: long answers spread out more than short ones. */
  tokenSlope: z.number().positive().default(1),
});

const outlookSchema = z.object({ ease: z.number(), tokens: z.number().nonnegative() });

export const valueArtifactSchema = z.object({
  version: z.string(),
  generatedAt: z.iso.date(),
  sources: z.array(z.object({ name: z.string(), url: z.url(), license: z.string() })),
  direct: kindSchema,
  reasoning: kindSchema,
  slope: z.number().positive(),
  /** What the panel's prompts looked like, to find the model that is usually best. */
  typical: z.array(z.object({ direct: outlookSchema, reasoning: outlookSchema })).min(1),
  /** offset = weights · [1, (index - 135) / 10, reasoning] */
  offset: z.array(z.number()).length(3),
  ability: z.object({
    index: z.record(z.string(), z.number()),
    families: z.record(z.string(), z.string()),
    released: z.record(z.string(), z.string()),
    weights: z.array(z.number()).length(7),
    publishedSd: z.number().positive(),
    estimatedSd: z.number().positive(),
    estimatedCap: z.number(),
  }),
});
export type ValueArtifact = z.infer<typeof valueArtifactSchema>;

const sigmoid = (z: number) => z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z));
const logit = (p: number) => { const q = Math.min(0.98, Math.max(0.02, p)); return Math.log(q / (1 - q)); };

export type PromptOutlook = ValueArtifact["typical"][number];

/** Read the prompt once; every model is then scored from the result. */
export function readPrompt(text: string, artifact: ValueArtifact): PromptOutlook {
  const terms = promptTerms(text);
  const apply = ({ bias, weights }: { bias: number; weights: readonly number[] }) => {
    let sum = bias;
    for (const [bucket, value] of terms) sum += value * weights[bucket]!;
    return sum;
  };
  const read = (kind: ValueArtifact["direct"]) => ({
    ease: artifact.slope * logit(apply(kind.pass)),
    tokens: Math.exp(Math.max(0, apply(kind.tokens)) * kind.tokenSlope) * kind.tokenFactor,
  });
  return { direct: read(artifact.direct), reasoning: read(artifact.reasoning) };
}

/** Chance of a right answer, averaged over what is not known about the model's ability. */
export function chanceOf(outlook: PromptOutlook, ability: Ability, reasoning: boolean, artifact: ValueArtifact): number {
  const [bias, slope, kind] = artifact.offset as [number, number, number];
  const mean = (reasoning ? outlook.reasoning : outlook.direct).ease + bias + slope * (ability.index - 135) / 10 + kind * Number(reasoning);
  const sd = slope * ability.sd / 10;
  return sigmoid(mean / Math.sqrt(1 + Math.PI * sd * sd / 8));
}
