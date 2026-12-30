/**
 * Lays out a finished prompt for a coding agent. Plain code, no model: every sentence of the user is kept
 * word for word, and the only additions are the fixed working rules below. The text is the same for every
 * agent (Claude Code, Codex, Cursor), because nothing in it depends on one of them.
 */
export interface AgentPromptInput {
  /** The improved prompt. */
  prompt: string;
  /** Where the work is, such as a folder or a file. Left out when empty. */
  place?: string;
  /** How the user will see that it is done. Left out when empty. */
  check?: string;
  /** Ask for a plan first and give the follow-up messages. */
  planFirst?: boolean;
}

/** One message to paste, or several to send one after the other. */
export type AgentPrompt = [first: string, ...next: string[]];

const LIMIT = /^(?:please )?(?:do not|don['’]t|never|avoid|only|keep|must not|it must|they must|you must|make sure|without|no )\b/i;

/** Sentences of plain paragraphs. Anything with code, a list or a quote over several lines stays in one piece. */
function sentences(prompt: string): string[] {
  if (/```|~~~|^\s*(?:[-*]|\d+[.)])\s/m.test(prompt)) return [prompt.trim()];
  return prompt.trim().split(/\n{2,}/).flatMap((paragraph) => paragraph.includes("\n") ? [paragraph.trim()]
    : paragraph.split(/(?<=[.!?])\s+(?=\p{Lu})/u).map((sentence) => sentence.trim())).filter(Boolean);
}

export function agentPrompt({ prompt, place, check, planFirst }: AgentPromptInput): AgentPrompt {
  const parts = sentences(prompt);
  const limits = parts.filter((part) => LIMIT.test(part));
  // A prompt of limits only has no goal to separate them from.
  const goal = limits.length === parts.length ? parts : parts.filter((part) => !LIMIT.test(part));
  const section = (title: string, lines: readonly string[]) => lines.length ? [`## ${title}\n${lines.join("\n")}`] : [];
  const bullets = (lines: readonly string[]) => lines.map((line) => `- ${line}`);
  const first = [
    ...section("Goal", [goal.join(" ")]),
    ...section("Where", place?.trim() ? [place.trim()] : []),
    ...section("Limits", limits.length < parts.length ? bullets(limits) : []),
    ...section("Done when", check?.trim() ? [check.trim()] : []),
    ...section("How to work", bullets([
      "Read the relevant code before you change anything.",
      "If a detail you need is missing, ask me instead of guessing.",
      planFirst ? "First write a short plan with numbered steps. Do not change any file until I agree." : "When you finish, run the checks and tell me what you changed and what you could not check.",
    ])),
  ].join("\n\n");
  return planFirst ? [
    first,
    "The plan is fine. Do step 1 only. Then run the checks, tell me the result, and wait.",
    "Continue with the next step in the same way. After the last step, tell me what you changed and what you could not check.",
  ] : [first];
}

/** The draft with the question and the user's answer added, ready for the rewrite. */
export const withAnswer = (draft: string, question: string, answer: string): string => `${draft.trim()}\n\nMore detail: ${question.trim()} ${answer.trim()}`;
