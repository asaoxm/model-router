import type { PromptOptimization, PromptOptimizationInput } from "../../src/lib/api/schemas";

export type PromptRewrite = Omit<PromptOptimization, "original" | "optimized">;
/** Per call: which local model edits. The editor's default when absent. */
export interface EditorCallOptions { model?: string }
export type PromptOptimizer = (input: PromptOptimizationInput, signal?: AbortSignal, options?: EditorCallOptions) => Promise<PromptRewrite>;
/** Local editor models, with the digest of the weights, so a suggestion can be made again. */
export interface PromptEditorCatalog {
  defaultModel: string;
  list(signal?: AbortSignal): Promise<Array<{ model: string; digest: string | null }>>;
}
/** Every edit runs at temperature 0 with this seed. */
export const EDITOR_SEED = 0;

/** Failed answers a prompt template produced, for a rewrite that fixes that kind of mistake. */
export interface PromptRepairInput {
  prompt: string;
  check: "contains" | "exact" | "regex" | "judge" | "json";
  failures: ReadonlyArray<{ input: string; expected: string; output: string }>;
}
export type PromptRepairer = (input: PromptRepairInput, signal?: AbortSignal, options?: EditorCallOptions) => Promise<PromptRewrite>;

const GREETING = /^(?:hi|hello|hey|hiya|good (?:morning|afternoon|evening)|thank you|thanks|how are you|how.s it going)(?:[.!,?\s]+(?:there|how are you|today|doing|doing today))?[.!,?\s]*$/i;
const UNCLEAR = /^(?:please\s+)?(?:fix|improve|rewrite|analy[sz]e|summari[sz]e|explain|review)\s+(?:this|it|that)[.!?\s]*$/i;

export function baselineRewrite(input: PromptOptimizationInput, note?: string): PromptRewrite {
  const optimizedPrompt = input.prompt.trim();
  const needsClarification = UNCLEAR.test(optimizedPrompt)
    && !input.inputModalities?.some((modality) => modality !== "text");
  return {
    optimizedPrompt,
    changes: optimizedPrompt === input.prompt ? [] : ["Trimmed whitespace at the start and end."],
    clarifyingQuestion: needsClarification ? "What should the model work on, and what result would you like?" : null,
    source: "baseline",
    model: null,
    notes: note ? [note] : [],
  };
}

export function needsModelRewrite(input: PromptOptimizationInput): boolean {
  const prompt = input.prompt.trim();
  return !GREETING.test(prompt) && !baselineRewrite(input).clarifyingQuestion;
}

const LITERALS = /(`{3,}|~{3,})[\s\S]*?\1|`[^`\r\n]+`|https?:\/\/[^\s<>"'\x60]+|"[^"\r\n]+"|“[^”\r\n]+”/gu;
const NUMBER = /[+−-]?\p{N}+(?:[.,:]\p{N}+)*(?:%|٪)?/gu;
const CONSTRAINT = /\b(?:do not|don['’]t|never|without|must not|only|exactly|at (?:least|most))\s+[^.!?;\r\n]+/giu;
const SCRIPTS = [/\p{Script=Latin}/u, /\p{Script=Devanagari}/u, /\p{Script=Hangul}/u, /\p{Script=Han}/u,
  /\p{Script=Hiragana}/u, /\p{Script=Katakana}/u, /\p{Script=Arabic}/u, /\p{Script=Cyrillic}/u,
  /\p{Script=Thai}/u, /\p{Script=Bengali}/u, /\p{Script=Tamil}/u, /\p{Script=Telugu}/u];

function embeddedJson(text: string): string[] {
  const snippets: string[] = [];
  for (const start of text.matchAll(/[\[{]/g)) {
    const index = start.index;
    let depth = 1;
    let quoted = false;
    for (let end = index + 1; end < text.length; end++) {
      const char = text[end];
      if (char === "\\" && quoted) { end++; continue; }
      if (char === '"') quoted = !quoted;
      if (quoted) continue;
      if (char === "{" || char === "[") depth++;
      if (char === "}" || char === "]") depth--;
      if (depth > 0) continue;
      const snippet = text.slice(index, end + 1);
      try {
        JSON.parse(snippet);
        snippets.push(snippet);
      } catch {
        // Brackets also appear in natural language and markdown.
      }
      break;
    }
  }
  return snippets;
}

/**
 * Reject obvious intent drift. The user still reviews the proposed rewrite.
 * With `allowAdditions`, the proposal may add numbers (a repair can add "in at
 * most 3 words"), but every number of the original must still be there.
 */
export function preservesPromptDetails(original: string, proposed: string, options: { allowAdditions?: boolean } = {}): boolean {
  const rest = (text: string) => text.replace(LITERALS, " ");
  const originalBody = rest(original);
  const proposedBody = rest(proposed);
  const originals = [...(original.match(LITERALS) ?? []), ...embeddedJson(original)];
  const literalsPreserved = originals.every((literal) => original.split(literal).length <= proposed.split(literal).length);
  const numberSignature = (text: string) => (text.match(NUMBER) ?? []).sort().join("|");
  const numbersKept = () => {
    const left = [...(proposed.match(NUMBER) ?? [])];
    return (original.match(NUMBER) ?? []).every((number) => {
      const at = left.indexOf(number);
      if (at < 0) return false;
      left.splice(at, 1);
      return true;
    });
  };
  const constraintsPreserved = [...originalBody.matchAll(CONSTRAINT)].every(([constraint]) =>
    proposedBody.toLowerCase().includes(constraint.trim().toLowerCase()),
  );
  const scriptsPreserved = SCRIPTS.every((script) => script.test(originalBody) === script.test(proposedBody));
  const numbersPreserved = options.allowAdditions ? numbersKept() : numberSignature(original) === numberSignature(proposed);
  return literalsPreserved && numbersPreserved && constraintsPreserved && scriptsPreserved;
}
