/**
 * How many parameters an open model has. Hugging Face counts them in the model's files. When it cannot, the
 * official page may say so: a local model finds the sentence, and code checks it. That model gets no tools and its
 * answer is used only as a pointer into the page, so a page with hidden instructions can at most give a wrong size.
 */
import { z } from "zod";

const filesSchema = z.object({ safetensors: z.object({ parameters: z.record(z.string(), z.number().nonnegative()) }) });
/** Number kinds in which one stored value is one parameter. Compressed models pack several into one. */
const ONE_EACH = /^(?:F64|F32|F16|BF16|F8_E4M3|F8_E5M2)$/;

/** Billions of parameters, or null when the files are missing or compressed. */
export function sizeFromFiles(raw: unknown): number | null {
  const parsed = filesSchema.safeParse(raw);
  if (!parsed.success) return null;
  let plain = 0;
  let packed = 0;
  for (const [kind, count] of Object.entries(parsed.data.safetensors.parameters)) if (ONE_EACH.test(kind)) plain += count; else packed += count;
  return plain > 0 && packed < plain * 0.02 ? Number((plain / 1e9).toPrecision(4)) : null;
}

const MAX_EXCERPT = 6_000;
const AMOUNT = /(\d[\d,]*(?:\.\d+)?)\s*(b|bn|billion|t|trillion|m|million)(?![a-z])/gi;
const SCALE: Readonly<Record<string, number>> = { b: 1, t: 1_000, m: 0.001 };

/** The lines of a page that speak of parameters and give an amount. */
export function sizeLines(page: string): string {
  return page.split(/\r?\n/).filter((line) => /param/i.test(line) && line.length < 2_000 && line.search(AMOUNT) >= 0).join("\n").slice(0, MAX_EXCERPT);
}

export interface PageSize { paramsB: number; quote: string }

/** Accepts the answer only if the page holds that exact text and the text holds that exact amount. */
export function checkedSize(lines: string, answer: { quote: string; amount: string }): PageSize | null {
  const quote = answer.quote.trim();
  if (quote.length < 8 || quote.length > 400 || !lines.includes(quote) || !/param/i.test(quote)) return null;
  const amounts = [...quote.matchAll(AMOUNT)].map((match) => Number(match[1]!.replaceAll(",", "")) * SCALE[match[2]![0]!.toLowerCase()]!);
  const [said] = [...answer.amount.matchAll(AMOUNT)].map((match) => Number(match[1]!.replaceAll(",", "")) * SCALE[match[2]![0]!.toLowerCase()]!);
  return said !== undefined && amounts.includes(said) && said >= 0.01 && said <= 20_000 ? { paramsB: said, quote } : null;
}
