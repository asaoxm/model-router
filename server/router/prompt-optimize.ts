import { guessWork } from "./work";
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

/** A result someone wants worked out: "how many", "what's the total", "calculate her profit". English only. */
const AMOUNT = /\b(?:how (?:many|much|long|old|far|fast|tall|heavy|big|often)|(?:what|calculate|compute|work out|figure out|find|tell me)\b[^.?!\n]{0,60}\b(?:total|cost|price|profit|amount|number|percent(?:age)?|average|sum|age|time|distance|speed|weight|salary|earnings|income|bill|change|difference|share|left|remaining))\b/i;
/** Drafts about a program or a tool take any input, so an unstated value is normal there. */
const PROGRAM = /\b(?:functions?|arrays?|strings|(?:a|binary|input|given) string|integers?|binary|algorithm|code|script|program|returns?|returned|inputs?|outputs?|api|sql|python|javascript|typescript|formula|index)\b|\b\w+_\w+\b|[[\]{}`]/i;
const STATES_A_NUMBER = /\d|\b(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen|half|twice)\b/i;

/** True for everyday calculations, where one unstated value makes the answer a guess. */
export function asksForAmount(prompt: string): boolean {
  return STATES_A_NUMBER.test(prompt) && AMOUNT.test(prompt) && !PROGRAM.test(prompt);
}

/** Someone wants a text written, or speaks about their own things: the drafts that can lean on a fact only the user has. English only. */
const PERSONAL = /\b(?:i|i'm|im|my|mine|me|we|our|ours|us|write|draft|compose|reply|tell|send|announce|invite|remind|make|create|prepare)\b/i;
/** Inputs of a method and results to look up are not the user's to supply. */
const WORKED_OUT = /\b(?:calculate|compute|predict|count|find the|substrings?|subarrays?|list of (?:numbers|words|strings))\b/i;

/** True when the draft may promise a detail that only the user knows, such as "tell them the new time". */
export function leansOnUser(prompt: string): boolean {
  return PERSONAL.test(prompt) && !WORKED_OUT.test(prompt) && !PROGRAM.test(prompt);
}

const WRITTEN_CODE = ["function", "script", "program", "regex", "query", "method", "macro", "formula"];
/** Words that leave open which one is meant. "The given list" and "a specified number" are inputs, and "what else" is small talk. */
const LEAVES_OPEN = /\b(?:some|certain|one|two|another|other|a|an|any|right|correct|n)\b/i;
const NOT_OPEN = /\b(?:given|specified|else)\b/i;
const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];

/** The same word, or a typo of it: up to two letters differ, in words of four letters or more. */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 2) return false;
  let row = Array.from({ length: b.length + 1 }, (_, at) => at);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1]! + 1, row[j]! + 1, row[j - 1]! + Number(a[i - 1] !== b[j - 1]));
    row = next;
  }
  return row[b.length]! <= 2;
}

/** True when the draft wants a small piece of code written. Work in a repository is left out: the project itself holds the details. English only. */
export function asksForCode(prompt: string): boolean {
  return wordsOf(prompt).some((word) => WRITTEN_CODE.some((kind) => word[0] === kind[0] && (sameWord(word, kind) || sameWord(word, `${kind}s`))));
}

/** An agent opens the project itself, so "What is the auth module?" helps nobody. Shorter drafts, such as "fix the bug", still get a question. */
const DESCRIBED_JOB_WORDS = 10;
export function agentCanLook(input: Pick<PromptOptimizationInput, "prompt" | "work">): boolean {
  // A calculation about a shop or an order can look like work on software.
  return !asksForAmount(input.prompt) && (input.work ?? guessWork(input.prompt)) === "agent" && wordsOf(input.prompt).length >= DESCRIBED_JOB_WORDS;
}

/** True when `words` stand in the draft, typos allowed, and leave open which thing is meant, such as "some of the numbers". */
export function leavesOpen(words: string, draft: string): boolean {
  if (!LEAVES_OPEN.test(words) || NOT_OPEN.test(words)) return false;
  const wanted = wordsOf(words), all = wordsOf(draft);
  return all.some((_, at) => wanted.every((word, offset) => all[at + offset] !== undefined && sameWord(word, all[at + offset]!)));
}

const LITERALS = /(`{3,}|~{3,})[\s\S]*?\1|`[^`\r\n]+`|https?:\/\/[^\s<>"'\x60]+|"[^"\r\n]+"|“[^”\r\n]+”/gu;
const NUMBER = /[+−-]?\p{N}+(?:[.,:]\p{N}+)*(?:%|٪)?/gu;
const CONSTRAINT = /\b(?:do not|don['’]t|never|without|must not|only|exactly|at (?:least|most))\s+[^.!?;\r\n]+/giu;
const SCRIPTS = [/\p{Script=Latin}/u, /\p{Script=Devanagari}/u, /\p{Script=Hangul}/u, /\p{Script=Han}/u,
  /\p{Script=Hiragana}/u, /\p{Script=Katakana}/u, /\p{Script=Arabic}/u, /\p{Script=Cyrillic}/u,
  /\p{Script=Thai}/u, /\p{Script=Bengali}/u, /\p{Script=Tamil}/u, /\p{Script=Telugu}/u];

const THOUSANDS = /^[+−-]?[1-9]\p{N}{0,2}(?:,\p{N}{3})+(?:\.\p{N}+)?%?$/u;
/** Numbers a rewrite adds for layout: list markers and labels such as "Day 1" or "Step 2:". */
const LIST_MARKER = /^[ \t]*(?:[#>*-]+[ \t]*)*\**\p{N}{1,2}[.)](?=\s)/gmu;
const LABEL = /^[ \t]*(?:[#>*-]+[ \t]*)*\**\p{Lu}\p{L}+[ \t]+\p{N}{1,2}(?=\**[ \t]*(?::|\(|\**[ \t]*$))/gmu;
const LAYOUT = [LIST_MARKER, LABEL];
const CONSTRAINT_START = /^(?:do not|don['’]t|never|without|must not|only|exactly|at (?:least|most))\s+/i;
const PLACEHOLDER = /\{\{\s*[\w.-]+\s*\}\}/g;
const NUMBER_WORDS: Record<string, RegExp> = {
  1: /\b(?:one|first|single|each|every|per)\b/i, 2: /\b(?:two|second|both|twice|pair)\b/i, 3: /\b(?:three|third)\b/i,
  4: /\b(?:four|fourth)\b/i, 5: /\b(?:five|fifth)\b/i, 6: /\b(?:six|sixth)\b/i, 7: /\b(?:seven|seventh)\b/i,
  8: /\b(?:eight|eighth)\b/i, 9: /\b(?:nine|ninth)\b/i, 10: /\b(?:ten|tenth)\b/i, 11: /\b(?:eleven|eleventh)\b/i, 12: /\b(?:twelve|twelfth|dozen)\b/i,
};

/** Every number with its count. "18,000" equals "18000", and "[1,2]" equals "[1, 2]". */
function numberCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [token] of text.matchAll(NUMBER)) {
    for (const value of THOUSANDS.test(token) ? [token.replaceAll(",", "")] : token.split(",")) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

/** Every original number is still there as often; a new value is allowed only for layout or when the original says it in words. */
function numbersKept(original: string, proposed: string, allowAdditions: boolean): boolean {
  const before = numberCounts(original);
  // Layout numbers must not stand in for a lost one, so they are removed first, unless the original has that layout too.
  const facts = numberCounts(LAYOUT.reduce((text, layout) => original.search(layout) >= 0 ? text : text.replace(layout, " "), proposed));
  return [...before].every(([value, count]) => (facts.get(value) ?? 0) >= count)
    && (allowAdditions || [...facts.keys()].every((value) => before.has(value) || NUMBER_WORDS[value]?.test(original)));
}

const NEGATION = /\b(?:not|never|no|without|avoid|cannot|nor)\b|n['’]t\b/i;
const LIMITS: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [/^only/i, /\b(?:only|just|solely|exclusively)\b/i],
  [/^exactly/i, /\b(?:exactly|precisely)\b/i],
  [/^at least/i, /\b(?:at least|or more|minimum|no (?:fewer|less) than)\b/i],
  [/^at most/i, /\b(?:at most|or (?:fewer|less)|up to|maximum|no more than)\b/i],
];
const FILLER = new Set("the and that this these those with for from into any all are was were has have had been you your his her its their our but use what how".split(" "));

/** The same kind of limit is still stated, and at least half of the words it applies to. */
function constraintKept(constraint: string, proposed: string): boolean {
  const text = proposed.toLowerCase();
  if (text.includes(constraint.trim().toLowerCase())) return true;
  const kind = LIMITS.find(([limit]) => limit.test(constraint))?.[1] ?? NEGATION;
  if (!kind.test(proposed)) return false;
  const words = (constraint.toLowerCase().replace(CONSTRAINT_START, "").match(/\p{L}{3,}/gu) ?? []).filter((word) => !FILLER.has(word)).slice(0, 6);
  // Compare word starts, so "rename" and "renaming" match.
  return words.filter((word) => text.includes(word.slice(0, 5))).length * 2 >= words.length;
}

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
        // Spacing inside JSON carries no meaning, so "[1,2]" and "[1, 2]" count as the same.
        snippets.push(JSON.stringify(JSON.parse(snippet)));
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
  const literalsKept = (original.match(LITERALS) ?? []).every((literal) => original.split(literal).length <= proposed.split(literal).length);
  const proposedJson = embeddedJson(proposed);
  const jsonKept = embeddedJson(original).every((snippet, _index, all) => {
    const times = (list: readonly string[]) => list.filter((entry) => entry === snippet).length;
    return times(proposedJson) >= times(all);
  });
  if (!literalsKept || !jsonKept) {
    problems.push("quoted text, code, links or JSON");
  }
  if (!numbersKept(original, proposed, options.allowAdditions ?? false)) problems.push("numbers");
  const placeholders = (text: string) => (text.match(PLACEHOLDER) ?? []).sort().join("|");
  if (!options.allowAdditions && placeholders(original) !== placeholders(proposed)) problems.push("the placeholders");
  const constraintsPreserved = [...originalBody.matchAll(CONSTRAINT)].every(([constraint]) => constraintKept(constraint, proposedBody));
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
