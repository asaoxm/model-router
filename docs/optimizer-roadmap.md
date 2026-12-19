# Prompt optimizer and guide roadmap

The plan that followed Improve prompt (decision 0030): make the optimizer
robust, then close the loop from "which prompt and model" to routing. Built in
five phases. Each phase has a decision note and updates the user guide,
[pick-model-and-prompt.md](pick-model-and-prompt.md).

## Local first

Not every feature has to run on Cloudflare Workers. The local Node gateway,
with Ollama and SQLite, is where the optimizer and the heavier features run; a
tunnel can expose it. Code that is already portable stays portable. A
local-only route answers on the Worker with `503 not_configured` and a sentence
saying it runs on the local gateway. Each local-only choice is recorded in its
decision note.

## Phases

| Phase | What | Decision | Status |
| --- | --- | --- | --- |
| 1 | Fix from failures, held-back failures, leak check | [0031](decisions/0031-improve-prompt-v2-honest-fixes.md) | Done |
| 2 | Larger local tests, successive halving, varied rewrites, editor choice, reproducible suggestions | [0032](decisions/0032-larger-local-tests-halving-and-editors.md) | Done |
| 3 | More preservation checks, "examples needed" hint, optimizer quality gate | [0033](decisions/0033-preservation-checks-sample-size-and-optimizer-gate.md) | Done |
| 4 | Cross-model check, prompt history, JSON check, example import | [0034](decisions/0034-carry-over-history-json-and-import.md) | Done |
| 5 | Routing rules from benchmark winners, drift re-runs, examples from Activity, cost against quality chart, prompt check in CI | [0035](decisions/0035-winner-rules-drift-activity-chart-ci.md) | Done |

## Principles every phase keeps

- A version is never scored on an example it was built from or gives away.
- "Clearly better" needs an exact McNemar p under 0.05 after Holm correction.
  Summaries come from templates.
- Every paid call is estimated, held and capped by a required spending limit.
- Suggestions, rewrites and fixes are free: they use the local editor only.
- Prompts and answers are never logged; examples from real traffic need
  prompt logging to be on.
