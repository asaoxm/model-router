# 0031: Improve prompt v2: fix from failures, held-back examples, leak check

Phase 1 of [optimizer-roadmap.md](../optimizer-roadmap.md).

## Context

Improve prompt (0030) rewrote a prompt blind: the editor saw only the prompt,
never which answers failed. The obvious fix, showing it the failures, creates
two new ways to fool the test: the editor can copy expected answers into the
prompt, and a version tuned to some examples looks better on those examples
by construction.

## Decision

- **Seen examples are not scored.** `PromptTestInput.seen` (optional) lists,
  per variant, the examples it was built from. Those pairs are not run, not
  priced in the estimate, not counted toward the 20-call cap
  (`promptTestCalls`), and left out of that variant's pass count and McNemar
  pairs. Items carry `excluded: "seen" | "leak"`, variants carry `excluded`.
  The original (variant 0) is always scored on every example.
- **Leak check** (`server/prompts/prompt-leak.ts`, `findLeaks`). A version leaks
  an example when it contains, more often than the original, the expected
  answer (contains, exact) or a six-word run of the reference (judge), or the
  example's input (3+ folded characters). Folding reuses the scorers'
  `normalizeText`: case, Latin accents, punctuation, whole words. Regex
  answers are patterns and are not checked. The test runner excludes leaked
  pairs for every non-original variant, including ones the user wrote.
- **Fix from failures.** New port `PromptRepairer` and strategy `repair`.
  `POST /admin/api/prompts/suggest` accepts `failures` (at most 5, each with its
  example index) and `examples` (for the leak check). The suggestion returns
  `seen`. A fix is rejected, with a note, when it is not a real model edit,
  changes the `{{input}}` count, drops original details
  (`preservesPromptDetails(..., { allowAdditions: true })`: new numbers are
  allowed, old ones must stay), or leaks any example.
- **Held back by default.** The console shows the editor every other failure
  of the original (`splitFailures`) and holds the rest back, so a fix is
  always scored on failures it never saw. It needs at least two failures.
- **Rule-found observations** (`server/prompts/prompt-diagnose.ts`). Before the
  editor runs, rules name the mistake: the answer was inside a longer reply
  (exact and regex checks), no answer at all, or a reply far longer than the
  expected answer. When there is one, the editor must make an edit.
- **Leak repair.** If the editor's version quotes a case, it is told which text
  and asked once more. If a leak is left only inside an aside such as
  "(e.g., 'Paris')" or "for example Lima", the aside is removed
  (`removeLeakedAsides`) and the change list says so. Any other leak rejects
  the version.
- The Ollama repairer runs at temperature 0 with seed 0 and a 90 s deadline.
  It is local-only, like the rewrite editor (see the local-first note in
  [optimizer-roadmap.md](../optimizer-roadmap.md)).

## Not done

- An automatic test → fix → test loop. Each round is one click, so a user sees
  every version and every run's cost before the next.
- Few-shot demonstrations. They now fit the rules (they would be `seen`), but
  with at most 10 examples they leave too few to score on. Revisit with the
  larger local limits of Phase 2.

## Checked

Unit tests for the leak check, aside removal, observations, exclusions (calls,
estimate, stats, cap), the repair strategy and its rejections, the Ollama
repairer (observation, seed, leak retry), and the console flow.

Live on `qwen3.5:2b` (local, $0), prompt "What is the capital of {{input}}?",
exact check, two failures "The capital of France is Paris." and "Lima is the
capital city of Peru.":

1. With only general instructions, the 2B editor returned the prompt
   unchanged, even after a rule-found observation was added.
2. With one worked example from another task (translation), it edited, but
   quoted "e.g., 'Paris'": the leak check caught it.
3. Told about the leak, it quoted it again. Aside removal then gave
   "What is the capital of {{input}}? Reply with ONLY the name of the capital
   city, with no other words.", with no leak, in about 3 s.
