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

const FIELD_NAME = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b|\b[a-z][a-z0-9]*(?:[A-Z][a-z0-9]+)+\b/g;
const FORMAT = /\b(?:json|jsonl|csv|tsv|yaml|xml|html|markdown|table|bullet(?:ed)? (?:points|list)|numbered list|one line|single line|code block)\b/gi;
const LENGTH = /\b\p{N}+\s*(?:words?|sentences?|characters?|chars?|bullets?|bullet points|lines?|paragraphs?|items?|tokens?)\b/giu;
const TONE = /\b(?:formal|informal|friendly|casual|professional|polite|playful|neutral|empathetic|humorous|serious|warm|enthusiastic|academic|technical|simple)\b/gi;
/** Common function words; enough to tell these languages apart in a prompt. */
const STOPWORDS: Record<string, ReadonlySet<string>> = {
  English: new Set("the and of to is in that it for you with on are this be as not or what your please".split(" ")),
  French: new Set("le la les et des est un une que pour dans vous pas sur avec ce qui il elle au du".split(" ")),
  Spanish: new Set("el la los las y de que es en un una por para con no se su lo al del".split(" ")),
  German: new Set("der die das und ist nicht ein eine zu den mit sie ich es auf für von dem bitte".split(" ")),
  Portuguese: new Set("o a os as e de que é em um uma para com não se do da no na por".split(" ")),
  Italian: new Set("il lo la gli le e di che è un una per con non si del della in sono".split(" ")),
};

const lower = (values: readonly string[]) => values.map((value) => value.toLowerCase());
const missing = (original: readonly string[], proposed: string) => {
  const text = proposed.toLowerCase();
  return [...new Set(lower(original))].filter((value) => !text.includes(value));
};

/** The language with the most stopwords, when the text has enough of them to say. */
export function dominantLanguage(text: string): string | null {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  let best: string | null = null;
  let bestCount = 0;
  let second = 0;
  for (const [language, stop] of Object.entries(STOPWORDS)) {
    const count = words.filter((word) => stop.has(word)).length;
    if (count > bestCount) { second = bestCount; bestCount = count; best = language; } else if (count > second) second = count;
  }
  return bestCount >= 3 && bestCount >= 2 * second ? best : null;
}

/**
 * What a rewrite dropped from the original, in plain words; empty when it kept
 * everything checked. The user still reviews the proposed rewrite.
 * With `allowAdditions`, the proposal may add numbers (a repair can add "in at
 * most 3 words"), but every number of the original must still be there.
 */
export function promptDetailProblems(original: string, proposed: string, options: { allowAdditions?: boolean } = {}): string[] {
  const problems: string[] = [];
  const rest = (text: string) => text.replace(LITERALS, " ");
  const originalBody = rest(original);
  const proposedBody = rest(proposed);
  const originals = [...(original.match(LITERALS) ?? []), ...embeddedJson(original)];
  if (!originals.every((literal) => original.split(literal).length <= proposed.split(literal).length)) {
    problems.push("quoted text, code, links or JSON");
  }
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
  if (!(options.allowAdditions ? numbersKept() : numberSignature(original) === numberSignature(proposed))) problems.push("numbers");
  const constraintsPreserved = [...originalBody.matchAll(CONSTRAINT)].every(([constraint]) =>
    proposedBody.toLowerCase().includes(constraint.trim().toLowerCase()),
  );
  if (!constraintsPreserved) problems.push("constraints such as \"only\" or \"never\"");
  if (!SCRIPTS.every((script) => script.test(originalBody) === script.test(proposedBody))) problems.push("the writing system");
  // Field names like user_id or firstName are usually a schema the answer must follow; case matters.
  const fields = [...new Set(originalBody.match(FIELD_NAME) ?? [])].filter((field) => !proposedBody.includes(field));
  if (fields.length) problems.push(`field names (${fields.slice(0, 3).join(", ")})`);
  const formats = missing(originalBody.match(FORMAT) ?? [], proposedBody);
  if (formats.length) problems.push(`the output format (${formats.slice(0, 3).join(", ")})`);
  const lengths = missing((originalBody.match(LENGTH) ?? []).map((limit) => limit.replace(/\s+/g, " ")), proposedBody.replace(/\s+/g, " "));
  if (lengths.length) problems.push(`length limits (${lengths.slice(0, 3).join(", ")})`);
  const tones = missing(originalBody.match(TONE) ?? [], proposedBody);
  if (tones.length) problems.push(`the tone (${tones.slice(0, 3).join(", ")})`);
  const from = dominantLanguage(originalBody);
  const to = dominantLanguage(proposedBody);
  if (from && to && from !== to) problems.push(`the language (${from} became ${to})`);
  return problems;
}

/** "a", "a and b", "a, b and c". */
export function joinList(items: readonly string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** Reject obvious intent drift. See promptDetailProblems for what is checked. */
export function preservesPromptDetails(original: string, proposed: string, options: { allowAdditions?: boolean } = {}): boolean {
  return promptDetailProblems(original, proposed, options).length === 0;
}
