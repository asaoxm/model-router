# Does the optimizer ask about missing details in everyday requests?

Date: 2026-12-30. No training and no paid calls. The [prompt model](prompt-model.md) learned to spot gaps in maths only, so this checks everything else.

**Short answer: it asks for 12 of 32 missing details, and never needlessly.** The untrained models find fewer. Unlike in maths, there is real room to improve.

## The set

64 requests written by hand (by Claude) in `fixtures/everyday-gaps.jsonl`: messages, plans, invitations, comparisons, short questions. In each, one detail
is needed: when, where, which one, or what happened. 32 are for development and 32 are kept for one last check of a finished change. All were written before
any model ran.

| Draft | Example | Right move |
|---|---|---|
| Complete | "Write a text to my team saying Friday's standup moves to 10:30 am. Keep it casual." | Don't ask |
| Missing | "Write a text to my team telling them the new time for Friday's standup. Keep it casual." | Ask for the time |
| Preference | The complete draft without "Keep it casual." | Don't ask: tone, length, audience and format are preferences |

A missing draft always points at the detail it lacks, so a person can notice every gap. In the maths test, more than half of the missed gaps could not be noticed.

## Results on the development half

| | Asked, detail missing (32) | Asked, nothing needed missing (64) | Right of 96 |
|---|---:|---:|---:|
| **Version 1, whole optimizer (the default)** | **12** | **0** | **76** |
| Stock Qwen 4B, whole optimizer | 9 | 2 | 71 |
| Stock Qwen 2B, whole optimizer (the old default) | 3 | 1 | 66 |
| Version 1, only the "try to solve it" step | 16 | 10 | 70 |
| Stock Qwen 4B, only the "try to solve it" step | 31 | 36 | 59 |

- Version 1 is clearly better than the old default (10 won, 0 lost, p 0.002) and not clearly better than stock Qwen 4B (6 won, 1 lost, p 0.13).
- 12 of 32 is 38%, with a 95% range of 23% to 55%.
- **By kind, version 1 found:** when 2 of 8, where 4, which 4, what 2.
- **All 12 questions were about the missing detail** when read by hand. A few are worded from the wrong side, such as "Which country am I flying to?".

## Why it misses 20

- **The app asks only when a draft points to missing material or has no subject.** That first check has examples such as "Proofread it." It is not told about a
  detail that the user promises but forgets, such as "the new time". The drafts it misses mostly read like that; the ones it catches name an unknown thing, such as
  "the city we booked".
- **The step that looks for a missing value runs only on calculations.** Turning it on for everything does not work: it asks for facts that a model should
  know ("What is the standard tip percentage in the United States?") or for the answer itself.

## Limits

- Small and written by one author, in English, with one gap in each draft.
- Not every miss ruins the answer. A model may write "[address]" and leave it to the user. How often that happens was not measured.
- The drafts are short and tidy. Long, messy ones may be harder.

## Next idea, not tried

Tell the first check about promised but unstated details, with a few examples that are not in this set, and test that on the development half. It needs no training.

## Reproduce

```bash
export OLLAMA_ORIGIN=http://127.0.0.1:11435
npx tsx training/towers/everyday-gaps.ts run dev router-prompt:4b-v1          # the whole optimizer
npx tsx training/towers/everyday-gaps.ts run dev router-prompt:4b-v1 solve    # only the step for calculations
npx tsx training/towers/everyday-gaps.ts report dev questions
```
