# Does the optimizer ask about missing details in everyday requests?

Date: 2026-12-30. No training and no paid calls. The [prompt model](prompt-model.md) learned to spot gaps in maths only, so this checks everything else.

**Short answer: after a change to its first check, it asks for 31 of 32 missing details in the final check, up from 14.** Needless questions rose from 0 to 2 of
64. The change needed no training ([decision 0052](decisions/0052-ask-for-promised-details.md)).

## The set

64 requests written by hand (by Claude) in `fixtures/everyday-gaps.jsonl`: messages, plans, invitations, comparisons, short questions. In each, one detail
is needed: when, where, which one, or what happened. 32 are for development and 32 were kept for one last check, now used. All were written before
any model ran.

| Draft | Example | Right move |
|---|---|---|
| Complete | "Write a text to my team saying Friday's standup moves to 10:30 am. Keep it casual." | Don't ask |
| Missing | "Write a text to my team telling them the new time for Friday's standup. Keep it casual." | Ask for the time |
| Preference | The complete draft without "Keep it casual." | Don't ask: tone, length, audience and format are preferences |

A missing draft always points at the detail it lacks, so a person can notice every gap. In the maths test, more than half of the missed gaps could not be noticed.

## Before the change (development half)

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

## Why it missed 20

- **The app asked only when a draft points to missing material or has no subject.** That first check has examples such as "Proofread it." It is not told about a
  detail that the user promises but forgets, such as "the new time". The drafts it misses mostly read like that; the ones it catches name an unknown thing, such as
  "the city we booked".
- **The step that looks for a missing value runs only on calculations.** Turning it on for everything does not work: it asks for facts that a model should
  know ("What is the standard tip percentage in the United States?") or for the answer itself.

## Limits

- Small and written by one author, in English, with one gap in each draft that a person can see. Real drafts will be harder, so expect less than 31 of 32.
- The code rule knows English words only. Other languages keep the old check.
- Not every miss ruins the answer. A model may write "[address]" and leave it to the user. How often that happens was not measured.
- The drafts here are short and tidy. **Messy ones are harder:** needless questions rose to 13 of 64, and a second step brought them down to 5 of 64 ([decision 0059](decisions/0059-tidy-before-asking.md)).

## After the change

The first check now also asks for a detail that the draft promises but does not give, and names that detail before it judges the draft.

| Version 1 in the whole optimizer | Asked, detail missing | Asked, nothing needed missing | Right |
|---|---:|---:|---:|
| Development, before | 12 of 32 | 0 of 64 | 76 of 96 |
| Development, after | 30 of 32 | 1 of 64 | 93 of 96 |
| **Final check, before** | **14 of 32** | **0 of 64** | **78 of 96** |
| **Final check, after** | **31 of 32** | **2 of 64** | **93 of 96** |

- In the final check it won 17 drafts and lost 2 (p 0.001). Both needless questions are about one request, a recommendation letter.
- Of its 31 questions there, 28 ask for the whole missing detail, and 3 for a part of it or something close.
- The final half was used once, after the change was finished.

**Needless questions elsewhere** (first check only):

| Drafts with nothing to ask for | Before | After |
|---|---:|---:|
| 166 messy maths, tool and programming tasks (development) | 0 | 3 |
| 142 more of those tasks, not looked at before | 1 | 6 |
| 160 real first messages from OpenAssistant (development) | 9 | 9 |
| 91 more real messages, not looked at before | 2 | 1 |
| 24 hand-written traps, such as "Write a message asking Sam what time the match starts" | 0 | 1 |

Some of the questions on real messages are fair, such as "What are the two PCs you're comparing?". The 24 clearly vague drafts of the optimizer gate still all get a
question, and the gate passes.

### What was tried

| First check | Gaps found (32) | Needless (64) | Needless on tasks (166) |
|---|---:|---:|---:|
| Old instructions | 11 | 0 | 0 |
| New rule and examples | 23 | 2 | not run |
| The same, naming the missing fact first | 31 | 3 | 28 |
| The same, with a rule about programs and look-ups | 31 | 3 | 24 |
| Asking what "only the user knows" | 31 | 1 | 28 |
| **The same, only on drafts that lean on the user** | **31** | **1** | **3** |

- **Naming the detail first made the largest difference.**
- **Words alone did not stop it from asking for a program's inputs.** A rule in code did: the new check runs only when a draft asks for something to be written or
  speaks of the user's own things, and is not about a program, a calculation or a look-up. Other drafts keep the old check.
- **Only the trained model uses it.** Stock Qwen 4B asked needlessly on 11 of 64 drafts, and Qwen 2B stopped asking at all.

## Reproduce

```bash
export OLLAMA_ORIGIN=http://127.0.0.1:11435
npx tsx training/towers/everyday-gaps.ts run dev router-prompt:4b-v1          # the whole optimizer
npx tsx training/towers/everyday-gaps.ts run dev router-prompt:4b-v1 solve    # only the step for calculations
npx tsx training/towers/everyday-gaps.ts report dev questions
```
