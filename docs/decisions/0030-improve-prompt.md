# 0030: Improve prompt: suggest versions, then score them

## Context

The Playground had two separate tools: **Optimize prompt** (one rewrite by the
local editor, never measured) and **Test prompt on examples** (scores versions
the user writes). Users asked for one feature that both improves a prompt and
proves whether the improvement helps.

## Decision

- One sheet, **Improve prompt** (Playground › More), replaces the test sheet.
  **Suggest versions** fills the empty versions; **Run test** scores all of
  them with the existing prompt test (pinned model, required spending limit,
  exact McNemar with Holm against the original).
- `POST /admin/api/prompts/suggest` `{ prompt, check, slots }` returns
  `{ suggestions: [{ strategy, label, prompt, changes }], notes }`. It is free:
  it calls only the local editor port, never a paid model. On the Worker,
  where there is no local editor, only the fixed edits are offered and a note
  says why.
- Strategies, at most `slots` (room left under 4 versions and 20 calls):
  - `rewrite`: the local editor's version, kept only if it is a real model
    rewrite, asks no clarifying question, and keeps the `{{input}}` count.
  - `answer-only`: for contains, exact and regex checks.
  - `reason-first`: for contains and judge checks.
  Each is skipped, with a note, when the prompt already does it.
- `PromptTestResult.recommended` (optional, nullable) is the highest-passing
  version that is clearly better, ties going to the cheaper one. The sheet
  offers **Use this version** only for it.

## Not done

Few-shot demonstrations built from the user's examples: the test would score
a version on the answers it contains. A held-out split would need more
examples than the 20-call limit allows.

## Check

Live on local models (2026-12-17, $0): for "What is the capital of
{{input}}?" with an exact check, the editor found nothing to change; the
answer-only version passed 5/5 against 0/5. That reads "no clear difference"
(p = 0.0625 with 5 pairs), so nothing was recommended.
