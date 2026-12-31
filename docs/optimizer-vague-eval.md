# Prompt editor on vague drafts

The earlier optimizer study used prompts that already stated their task and
format, so it couldn't show whether the editor helps with vague drafts
([public development results](routerlm-public-development.md)). This
evaluation checks the behavior that matters there. Does the editor ask one
question when a draft can't be answered as written, and leave complete drafts
alone?

## Sets

- `fixtures/vague-prompts.jsonl`: development set of 32 authored drafts. 16 need
  a question and 16 are complete, and literals are marked for protection. It was
  used to choose the design below.
- `fixtures/vague-prompts-holdout.jsonl`: 16 drafts (8 and 8), written *after*
  the design was fixed and not used to tune it. Report this one.

Both sets were authored for this project in English, plus two Hindi drafts in
development. They are small. Read the rates with their intervals, not as
precise numbers.

## Scoring

`server/router/prompt-eval.ts` is pure. For each draft it records whether the
editor asked a question and whether the rewrite kept every protected literal.
It also applies the live editor's drift check (numbers, constraints, quoted
text, script). Summary text comes from a template.

```
pnpm eval:optimizer                    # basic editor, offline
pnpm eval:optimizer -- --live          # plus local Qwen3.5 2B through loopback Ollama
pnpm eval:optimizer -- --live --cases=fixtures/vague-prompts-holdout.jsonl
```

Reports go to `training/data/exports/optimizer-vague/`.

## What changed and why

The original editor asked Qwen to rewrite the draft and ask a question "if
critical details are missing". On the development set it asked on **1/16**
vague drafts. That one question came from the basic editor's fixed phrase list,
and on the rest Qwen rewrote the vague draft instead. Asking it to first list
missing details swung the other way. It asked on 16/16 vague *and* 16/16
complete drafts, because a 2B model always finds something "missing", such as
tone, audience or a date range.

The editor now makes a short yes/no call first: "can this draft be answered as
written?" Six worked examples, none from either set, separate missing material
from missing preferences. An unanswerable draft is returned unchanged with the
question. Otherwise the rewrite runs as before. A failed check never blocks the
rewrite. Both calls use the same context size, because a different `num_ctx`
makes Ollama reload the model. In one run that pushed the median edit time
from about 1.8 s to 13 s.

## Results (laptop GPU, 8 GB, Ollama 0.40.22, qwen3.5:2b, temperature 0)

| Set | Editor | Asked on vague | Asked on complete | Kept protected details | Median time |
| --- | --- | ---: | ---: | ---: | ---: |
| Development | Basic | 1/16 | 0/16 | 32/32 | 0 ms |
| Development | Qwen, before | 1/16 | 0/16 | 32/32 | 1.3 s |
| Development | Qwen, with check | 13/16 | 0/16 | 32/32 | 1.8 s |
| **Held-out** | Basic | 0/8 | 0/8 | 16/16 | 0 ms |
| **Held-out** | **Qwen, with check** | **6/8** | **0/8** | **16/16** | 3.1 s |

The held-out misses were "Shorten this paragraph." and "Turn my notes into
slides.", where the request names the missing material but doesn't include it.
"Write an email." and "Summarize the report." were missed in development for the
same reason. This is a known gap. A measured gain in downstream answer quality
still needs a graded evaluation, which this one is not.

## Quality gate (decision 0033)

The editor now also has a gate. `fixtures/optimizer-gate.json` sets floors:
question recall at least 70%, needless questions at most 20%, kept details at
least 90%, and usable fixes from failures at least 50%. The fixes are scored on
`fixtures/repair-cases.jsonl` (six prompts with failed answers, one per kind of
mistake) through the same suggest path as the console. A usable fix passed
every check: real change, `{{input}}` kept, details kept, no leak, and not
almost the same as the original.

CI has no Ollama, so the live editor's answers are recorded:

```bash
pnpm eval:optimizer -- --live --record --gate
```

That writes `fixtures/optimizer-recorded.json`, with the model and its weights
digest. The `optimizer-gate` workflow replays those answers through today's
checks with `--replay --gate`, so a change to the checks or the suggest path
that loses quality fails the build. After changing the editor's instructions,
record again: the gate runs live.

Recorded 2026-12-19, qwen3.5:2b (0689d440): 13/16 asked on vague drafts, 0/16
on complete ones, 32/32 details kept, 5/6 usable fixes. The miss: for the
sentiment prompt, the editor only added a comma.
