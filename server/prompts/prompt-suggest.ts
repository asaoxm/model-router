/**
 * Improved versions of a prompt, made before any paid call so the user can read
 * and edit them, then score them with a prompt test. Portable: the rewrite comes
 * from an injected optimizer port (the local Ollama editor on Node), and the
 * other strategies are fixed, explainable edits.
 *
 * A version fixed from failed answers records the examples it learned from,
 * and the test never scores it on them. Few-shot demonstrations are still not
 * offered: they would leave too few unseen examples to score on.
 */
import type { PromptSuggestInput, PromptSuggestResult, PromptSuggestion } from "../../src/lib/api/schemas";
import { EDITOR_SEED, type PromptOptimizer, type PromptRepairer } from "../router/prompt-optimize";
import { findLeaks, removeLeakedAsides } from "./prompt-leak";

/** The local editors; absent on the Worker, where only fixed edits are offered. */
export interface PromptEditors {
  optimize?: PromptOptimizer;
  repair?: PromptRepairer;
  /** The local model that edits, and its weights' digest, recorded on each suggestion. */
  model?: string;
  digest?: string | null;
}

type Style = "clearer" | "concise" | "structured";
const STYLES: ReadonlyArray<{ style: Style; label: string; name: string }> = [
  { style: "clearer", label: "Rewritten for clarity", name: "" },
  { style: "concise", label: "Made concise", name: "concise " },
  { style: "structured", label: "Given structure", name: "structured " },
];
/** Two versions this alike, by shared words, test the same thing. */
const NEAR_DUPLICATE = 0.9;

export function wordSimilarity(a: string, b: string): number {
  const left = new Set(a.toLowerCase().match(/[\p{L}\p{N}{}]+/gu) ?? []);
  const right = new Set(b.toLowerCase().match(/[\p{L}\p{N}{}]+/gu) ?? []);
  if (!left.size && !right.size) return 1;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared++;
  return shared / (left.size + right.size - shared);
}

const editorInfo = (editors: PromptEditors, model: string | null, style: Style | null): PromptSuggestion["editor"] => ({
  model: model ?? editors.model ?? "unknown", digest: editors.digest ?? null, temperature: 0, seed: EDITOR_SEED, style,
});

const PLACEHOLDER = "{{input}}";
const ANSWER_ONLY = "Reply with only the answer, with no explanation.";
const JSON_ONLY = "Reply with only the JSON, with no other text and no code fence.";
const REASON_FIRST = "Think it through in a few short steps, then give the final answer on the last line.";
const ASKS_ANSWER_ONLY = /\b(?:only (?:the|with the|reply with the)? ?answer|answer only|no explanation|nothing else)\b/i;
const ASKS_REASONING = /\b(?:step[- ]by[- ]step|think (?:it )?through|show (?:your )?(?:work|reasoning))\b/i;

const count = (text: string, part: string) => text.split(part).length - 1;

/** Adds an instruction after the prompt, keeping a trailing `{{input}}` last. */
function withInstruction(prompt: string, instruction: string): string {
  const trimmed = prompt.trim();
  if (trimmed.endsWith(PLACEHOLDER) && count(trimmed, PLACEHOLDER) === 1) {
    const head = trimmed.slice(0, -PLACEHOLDER.length).trimEnd();
    return `${head}\n${instruction}\n\n${PLACEHOLDER}`;
  }
  return `${trimmed}\n\n${instruction}`;
}

/**
 * A prompt that ends with its only `{{input}}` is edited without it, and the
 * placeholder is put back after: small editors often drop it otherwise.
 */
export function splitTrailingInput(prompt: string): { head: string; join: (edited: string) => string } | null {
  const trimmed = prompt.trim();
  if (!trimmed.endsWith(PLACEHOLDER) || count(trimmed, PLACEHOLDER) !== 1) return null;
  const head = trimmed.slice(0, -PLACEHOLDER.length).trimEnd();
  if (!head) return null;
  return { head, join: (edited) => `${edited.trim()}\n\n${PLACEHOLDER}` };
}

async function rewrite(prompt: string, editors: PromptEditors, kind: (typeof STYLES)[number], signal?: AbortSignal):
  Promise<{ suggestion: PromptSuggestion | null; note: string | null }> {
  const { optimize } = editors;
  const no = `No ${kind.name}rewrite`;
  if (!optimize) return { suggestion: null, note: `${no}: the local prompt editor runs only with the local gateway and Ollama.` };
  const trailing = splitTrailingInput(prompt);
  const text = trailing?.head ?? prompt;
  let result;
  try {
    result = await optimize(kind.style === "clearer" ? { prompt: text } : { prompt: text, style: kind.style }, signal,
      editors.model ? { model: editors.model } : undefined);
  } catch {
    return { suggestion: null, note: `${no}: the local prompt editor did not answer.` };
  }
  const edited = result.optimizedPrompt.trim();
  const proposed = trailing && edited !== text && !edited.includes(PLACEHOLDER) ? trailing.join(edited) : edited === text ? prompt.trim() : edited;
  if (result.clarifyingQuestion) {
    return { suggestion: null, note: `${no}: the editor needs more detail first. ${result.clarifyingQuestion}` };
  }
  if (result.source !== "ollama" || !proposed || proposed === prompt.trim()) {
    return { suggestion: null, note: `${no}: the editor found nothing to change.` };
  }
  // Every example is pasted at {{input}}; a rewrite that moves or drops it tests something else.
  if (count(proposed, PLACEHOLDER) !== count(prompt, PLACEHOLDER)) {
    return { suggestion: null, note: `${no}: the editor's version lost the {{input}} placeholder.` };
  }
  return {
    suggestion: {
      strategy: "rewrite",
      label: kind.label,
      prompt: proposed,
      changes: result.changes.length ? result.changes : ["Reworded by the local prompt editor."],
      editor: editorInfo(editors, result.model, kind.style),
    },
    note: null,
  };
}

async function repair(input: PromptSuggestInput, prompt: string, editors: PromptEditors, signal?: AbortSignal):
  Promise<{ suggestion: PromptSuggestion | null; note: string | null }> {
  const repairer = editors.repair;
  const failures = input.failures ?? [];
  if (!failures.length) return { suggestion: null, note: null };
  if (!repairer) return { suggestion: null, note: "No fixed version: the local editor runs only with the local gateway and Ollama." };
  const trailing = splitTrailingInput(prompt);
  let result;
  try {
    result = await repairer({ prompt: trailing?.head ?? prompt, check: input.check, failures }, signal,
      editors.model ? { model: editors.model } : undefined);
  } catch {
    return { suggestion: null, note: "No fixed version: the local editor did not answer." };
  }
  const examples = input.examples ?? failures.map(({ input: text, expected }) => ({ input: text, expected }));
  const changes = [...result.changes];
  const edited = result.optimizedPrompt.trim();
  let proposed = !trailing ? edited : edited === trailing.head ? prompt : edited.includes(PLACEHOLDER) ? edited : trailing.join(edited);
  if (result.source !== "ollama" || !proposed || proposed === prompt) {
    return { suggestion: null, note: `No fixed version: ${result.notes[0] ?? "the editor found no general fix."}` };
  }
  // Small editors quote a test answer as an "e.g."; drop just that aside when it is the only leak.
  const cleaned = removeLeakedAsides(proposed, prompt, examples, input.check);
  if (cleaned) {
    proposed = cleaned;
    changes.push("An example that quoted a test answer was removed.");
    if (proposed === prompt) return { suggestion: null, note: "No fixed version: without the test answers it quoted, nothing was left to change." };
  }
  if (count(proposed, PLACEHOLDER) !== count(prompt, PLACEHOLDER)) {
    return { suggestion: null, note: "No fixed version: the editor's version lost the {{input}} placeholder." };
  }
  if (wordSimilarity(proposed, prompt) >= NEAR_DUPLICATE) {
    return { suggestion: null, note: "No fixed version: the editor's version was almost the same as the original." };
  }
  // Checked against every example, not just the failures it saw: a fix must not pass by knowing answers.
  const leaks = findLeaks(proposed, prompt, examples, input.check);
  if (leaks.length) {
    const kind = leaks.some((leak) => leak.kind === "answer") ? "an expected answer" : "a test input";
    return { suggestion: null, note: `No fixed version: the editor's version contained ${kind}, so it would pass by knowing it.` };
  }
  const seen = [...new Set(failures.map((failure) => failure.example))].sort((a, b) => a - b);
  return {
    suggestion: {
      strategy: "repair",
      label: "Fixed from failures",
      prompt: proposed,
      changes: changes.length ? changes : ["Reworded by the local editor to avoid the failed answers."],
      seen,
      editor: editorInfo(editors, result.model, null),
    },
    note: null,
  };
}

export async function suggestPromptVersions(
  input: PromptSuggestInput,
  editors: PromptEditors = {},
  signal?: AbortSignal,
): Promise<PromptSuggestResult> {
  const prompt = input.prompt.trim();
  const suggestions: PromptSuggestion[] = [];
  const notes: string[] = [];

  // The fix comes first: it is the only version that has looked at what went wrong.
  const repaired = await repair(input, prompt, editors, signal);
  if (repaired.suggestion) suggestions.push(repaired.suggestion);
  if (repaired.note) notes.push(repaired.note);

  const fixed: PromptSuggestion[] = [];
  // An exact, contains or pattern check reads the answer itself; extra prose can only hurt.
  if (input.check === "json") {
    if (/\bonly (?:the )?json\b|\bjson only\b/i.test(prompt)) notes.push("No JSON-only version: your prompt already asks for only JSON.");
    else fixed.push({
      strategy: "answer-only",
      label: "JSON only",
      prompt: withInstruction(prompt, JSON_ONLY),
      changes: ["Asks for just the JSON, which is what your pass rule reads."],
    });
  } else if (input.check !== "judge") {
    if (ASKS_ANSWER_ONLY.test(prompt)) notes.push("No answer-only version: your prompt already asks for only the answer.");
    else fixed.push({
      strategy: "answer-only",
      label: "Answer only",
      prompt: withInstruction(prompt, ANSWER_ONLY),
      changes: ["Asks for just the answer, which is what your pass rule checks."],
    });
  }

  // Brief reasoning helps on multi-step tasks, but an exact match fails on any extra text.
  if (input.check === "contains" || input.check === "judge") {
    if (ASKS_REASONING.test(prompt)) notes.push("No reasoning-first version: your prompt already asks for reasoning.");
    else fixed.push({
      strategy: "reason-first",
      label: "Brief reasoning first",
      prompt: withInstruction(prompt, REASON_FIRST),
      changes: ["Lets the model reason briefly before it answers. Answers get longer and cost more."],
    });
  }

  // Rewrites fill the room the other versions leave: one at least, three at most, each a different kind.
  const rewrites = Math.max(1, Math.min(STYLES.length, input.slots - suggestions.length - fixed.length));
  for (const kind of STYLES.slice(0, rewrites)) {
    const rewritten = await rewrite(prompt, editors, kind, signal);
    const twin = rewritten.suggestion && [prompt, ...suggestions.map((s) => s.prompt)]
      .some((other) => wordSimilarity(other, rewritten.suggestion!.prompt) >= NEAR_DUPLICATE);
    if (twin) notes.push(`No ${kind.name}rewrite: it was almost the same as another version.`);
    else if (rewritten.suggestion) suggestions.push(rewritten.suggestion);
    if (rewritten.note) notes.push(rewritten.note);
    // Without an editor, every kind would fail the same way; say it once.
    if (!editors.optimize) break;
  }
  suggestions.push(...fixed);

  if (suggestions.length > input.slots) {
    notes.push(`Only ${input.slots} version${input.slots === 1 ? "" : "s"} fit the test's call limit; fewer examples leave room for more.`);
  }
  return { suggestions: suggestions.slice(0, input.slots), notes };
}
