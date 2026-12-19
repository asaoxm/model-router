# 0032: Larger local tests, successive halving, varied rewrites, editor choice

Phase 2 of [optimizer-roadmap.md](../optimizer-roadmap.md).

## Context

Every prompt test was capped at 4 versions, 10 examples and 20 calls, the
limit of one Worker invocation (50 subrequests). With 10 examples a
difference is rarely clear, and only one rewrite fit. Rewrites came from one
fixed editor model, with nothing recorded to make them again.

## Decision

- **Limits per gateway** (local-only). The schema accepts up to 8 versions,
  50 examples and 200 calls (`LOCAL_PROMPT_TEST_LIMITS`). The API enforces the
  gateway's own limits: the Worker keeps 4, 10 and 20
  (`WORKER_PROMPT_TEST_LIMITS`), with an error that suggests the local
  gateway. `GET /admin/api/prompts/limits` returns the limits and the local
  editor models; the console sizes the form from it.
- **Successive halving** (`plan: "halving"`, at least 3 versions and 3
  examples). Every version runs on the first third of the examples
  (`halvingPlan`); the original and the better half, by screening pass rate
  then cost, go on to the rest. Screening answers are marked `screening` and
  are not part of any verdict: comparisons, pass counts and ranges use only
  the examples after screening, so the selection cannot bias them. Holm
  corrects over the kept comparisons only, which is where the extra power
  comes from. Dropped versions show their screening score. The estimate
  prices the screening, the original and the costliest versions that could go
  on, an upper bound.
- **Varied rewrites.** `PromptOptimizationInput.style` (`clearer`, `concise`,
  `structured`). Rewrites fill the room the fixed edits leave, up to three,
  one per style. A rewrite whose words overlap another version's by 90% or
  more (`wordSimilarity`) is dropped with a note.
- **Trailing placeholder.** A prompt that ends with its only `{{input}}` is
  edited without it, and the placeholder is put back. Live, the 2B editor
  dropped it in every rewrite before this change.
- **Editor choice.** `PromptEditorCatalog` lists local Ollama chat models from
  `/api/tags` (embedding models are skipped). `editorModel` on
  `/prompts/suggest` must be one of them. The console shows the picker when
  there is more than one.
- **Reproducible suggestions.** Every edit runs at temperature 0 with
  `EDITOR_SEED` 0. Rewrites and fixes carry
  `editor: { model, digest, temperature, seed, style }`, shown under the
  version as "Written by qwen3.5:2b · weights 0689d440 · temperature 0, seed 0".

## Not done

- Few-shot demonstrations: still left out. Halving and larger tests make them
  possible (they would be `seen`), but they need a way to pick which examples
  become demonstrations without peeking at results. Revisit after Phase 4's
  example import.

## Checked

Unit tests for halving (calls, kept versions, dropped items, Holm over kept
comparisons, estimate bound), the limits API, styled rewrites with
de-duplication and editor details, the trailing placeholder, the editor
catalog, and the console (editor picker, screening, call count, dropped rows).

Live on `qwen3.5:2b` ($0), a wordy review-sentiment prompt with a trailing
`{{input}}`:

1. Before the trailing-placeholder change: all three rewrites were rejected
   for losing `{{input}}`.
2. After it: one clarity rewrite; the concise and structured requests came
   back as near copies (dropped as duplicates). The 2B model ignored a style
   line at the end of the system prompt.
3. With one worked example per style, "concise" copied the example's sentence
   ("State what the sender wants.") into the prompt. Examples were removed.
4. With the style request in the user turn and no examples: three distinct
   rewrites (clear, one-line concise, Task/Rules/Output) plus answer-only and
   reasoning-first, in 5.4 s.
