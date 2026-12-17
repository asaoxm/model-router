/**
 * Improved versions of a prompt, made before any paid call so the user can read
 * and edit them, then score them with a prompt test. Portable: the rewrite comes
 * from an injected optimizer port (the local Ollama editor on Node), and the
 * other strategies are fixed, explainable edits.
 *
 * Few-shot demonstrations built from the user's examples are deliberately not
 * offered: the test would then score a version on the answers it was shown.
 */
import type { PromptSuggestInput, PromptSuggestResult, PromptSuggestion } from "../../src/lib/api/schemas";
import type { PromptOptimizer } from "../router/prompt-optimize";

const PLACEHOLDER = "{{input}}";
const ANSWER_ONLY = "Reply with only the answer, with no explanation.";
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

async function rewrite(prompt: string, optimize: PromptOptimizer | undefined, signal?: AbortSignal):
  Promise<{ suggestion: PromptSuggestion | null; note: string | null }> {
  if (!optimize) return { suggestion: null, note: "No rewrite: the local prompt editor runs only with the local gateway and Ollama." };
  let result;
  try {
    result = await optimize({ prompt }, signal);
  } catch {
    return { suggestion: null, note: "No rewrite: the local prompt editor did not answer." };
  }
  const proposed = result.optimizedPrompt.trim();
  if (result.clarifyingQuestion) {
    return { suggestion: null, note: `No rewrite: the editor needs more detail first. ${result.clarifyingQuestion}` };
  }
  if (result.source !== "ollama" || !proposed || proposed === prompt.trim()) {
    return { suggestion: null, note: "No rewrite: the editor found nothing to change." };
  }
  // Every example is pasted at {{input}}; a rewrite that moves or drops it tests something else.
  if (count(proposed, PLACEHOLDER) !== count(prompt, PLACEHOLDER)) {
    return { suggestion: null, note: "No rewrite: the editor's version lost the {{input}} placeholder." };
  }
  return {
    suggestion: {
      strategy: "rewrite",
      label: "Rewritten for clarity",
      prompt: proposed,
      changes: result.changes.length ? result.changes : ["Reworded by the local prompt editor."],
    },
    note: null,
  };
}

export async function suggestPromptVersions(
  input: PromptSuggestInput,
  optimize?: PromptOptimizer,
  signal?: AbortSignal,
): Promise<PromptSuggestResult> {
  const prompt = input.prompt.trim();
  const suggestions: PromptSuggestion[] = [];
  const notes: string[] = [];

  const rewritten = await rewrite(prompt, optimize, signal);
  if (rewritten.suggestion) suggestions.push(rewritten.suggestion);
  if (rewritten.note) notes.push(rewritten.note);

  // An exact, contains or pattern check reads the answer itself; extra prose can only hurt.
  if (input.check !== "judge") {
    if (ASKS_ANSWER_ONLY.test(prompt)) notes.push("No answer-only version: your prompt already asks for only the answer.");
    else suggestions.push({
      strategy: "answer-only",
      label: "Answer only",
      prompt: withInstruction(prompt, ANSWER_ONLY),
      changes: ["Asks for just the answer, which is what your pass rule checks."],
    });
  }

  // Brief reasoning helps on multi-step tasks, but an exact match fails on any extra text.
  if (input.check === "contains" || input.check === "judge") {
    if (ASKS_REASONING.test(prompt)) notes.push("No reasoning-first version: your prompt already asks for reasoning.");
    else suggestions.push({
      strategy: "reason-first",
      label: "Brief reasoning first",
      prompt: withInstruction(prompt, REASON_FIRST),
      changes: ["Lets the model reason briefly before it answers. Answers get longer and cost more."],
    });
  }

  if (suggestions.length > input.slots) {
    notes.push(`Only ${input.slots} version${input.slots === 1 ? "" : "s"} fit the test's call limit; fewer examples leave room for more.`);
  }
  return { suggestions: suggestions.slice(0, input.slots), notes };
}
