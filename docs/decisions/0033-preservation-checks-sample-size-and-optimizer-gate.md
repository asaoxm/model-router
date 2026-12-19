# 0033: Named preservation checks, "more examples needed", optimizer gate

Phase 3 of [optimizer-roadmap.md](../optimizer-roadmap.md).

## Context

The drift check returned only true or false, and missed several ways a
rewrite changes a task: field names, output format, length limits, tone and
language (English rewritten as French kept the script, so it passed). Results
said "add examples" without saying how many. Nothing stopped a change to the
editor from quietly making it worse.

## Decision

- **`promptDetailProblems(original, proposed)`** returns what a rewrite
  dropped, in plain words; `preservesPromptDetails` is now its boolean form.
  New checks: field names (`snake_case`, `camelCase`, case-sensitive), output
  formats (JSON, CSV, table, bullet list and similar), length limits
  ("50 words"), tone words (formal, friendly and similar), and the dominant
  language by function words (English, French, Spanish, German, Portuguese,
  Italian; judged only with 3+ function words and a 2:1 lead). Editor notes
  now say which detail was dropped.
- **`moreExamplesNeeded(wins, losses, pairs, comparisons)`**: the smallest
  number of extra paired examples, at the observed rates, for an exact
  McNemar p under 0.05 times the number of comparisons (the worst Holm
  factor). Set on a comparison that is better but not clear; the summary says
  "About N more examples like these would show a difference this size
  clearly", or that no practical number would. 5 against 0 needs 1 more.
- **Optimizer gate.** `checkOptimizerGate` against
  `fixtures/optimizer-gate.json`; repair cases in
  `fixtures/repair-cases.jsonl`. `pnpm eval:optimizer` gains `--record`
  (save the live editor's answers), `--replay` (score saved answers with
  today's code) and `--gate` (exit 1 below the floors). A new workflow,
  `optimizer-gate`, runs `--replay --gate`.
- Fixes from failures also edit only the text before a trailing `{{input}}`,
  diagnose anchored patterns found inside a longer reply, flag replies over
  three times the expected length, and are rejected when almost the same as
  the original (90% shared words).

## Checked

Unit tests for each named check, the language detector, the hint (including
the summary text), the gate and the repair fixtures. Live, $0, on qwen3.5:2b:
the first gated run fixed 3/6 failing prompts; the placeholder and diagnosis
changes raised it to 6/6, and rejecting near-identical fixes brought it to an
honest 5/6. The recorded answers replay to the same numbers.
