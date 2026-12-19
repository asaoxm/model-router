# 0034: Cross-model check, prompt history, JSON check, example import

Phase 4 of [optimizer-roadmap.md](../optimizer-roadmap.md).

## Context

A version that wins on one model was offered as "the" better prompt, with no
way to see whether it helps on others. Tested versions were lost when the
sheet closed. Structured output had no pass rule, and examples had to be typed
one per line.

## Decision

- **Cross-model check.** `POST /admin/api/prompts/carry-over`
  (`promptCarryOverInputSchema`): the original and one version on up to three
  models, one after another, under one spending limit shared by all
  (`runCarryOver`). Each model's run is a normal prompt test (pinned provider,
  held spend, `seen` examples left out); before each model the remaining limit
  must cover its minimum, or the check stops and says so. Verdicts are exact
  McNemar per model, Holm-corrected across the models that ran. The summary is
  a template. Calls count against the gateway's limit. The console offers it
  only for a recommended version.
- **Prompt history.** New table `prompt_versions` (migration
  `0004_prompt_versions`) in the shared SQL store, used by SQLite and D1, and
  the memory store; `savePromptVersions`, `listPromptVersions`,
  `deletePromptVersion` on `BenchStore`. Routes `GET`, `POST` and
  `DELETE /admin/api/prompts/history`. A version keeps its prompt, label,
  model, check, passes, verdict, adjusted p and whether it was recommended.
  Versions are saved only when the user chooses **Save to history**, like a
  task set: they are prompts the user chose to keep, not request logs, so the
  prompt-logging switch does not apply. **Prompt history** (Playground ›
  More) groups them by name, shows a word diff against the version saved
  before, and can put one in the composer.
- **JSON check.** `check: "json"`: the answer is JSON equal to the expected
  JSON, key order aside, array order kept, prose or a code fence around it
  allowed. It is scored as a JSON schema with one `const`, so a saved task set
  scores the same way in Benchmarks. To make that work, the JSON schema
  scorer's `const` now compares objects and arrays deeply and the extractor
  reads arrays: `SCORER_VERSION` 3. Every expected answer must be a JSON
  object or array. The fixed edit for JSON is "JSON only", and fixes from
  failures are told when a reply had no JSON or had text around it.
- **Example import.** In the browser only (`parseExampleFile`): CSV or TSV with
  a header (`input`/`question`/`prompt`/`text`, and
  `expected`/`answer`/`output`/`completion`/`label`/`reference`), otherwise
  the first two columns; JSONL; or a JSON array. Rows without an answer are
  skipped with a note, and the gateway's example limit is kept. Line breaks
  in an input are written `\n` in the examples box, a backslash `\\`.

## Checked

Unit tests: the runner (Holm across models, shared limit, stop, seen), the
routes, storage round trips on SQLite and memory, JSON scoring, the import
parser, the word diff, and the console (import, JSON check, cross-model
check, save, history sheet with diff, apply, delete and its empty state).
