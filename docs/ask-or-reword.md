# Study 1: does asking one question help more than rewording?

Run on 2026-12-30. The rules were written first, in the [study plan](study-plan.md). Everything ran on local models, at no cost.

**Short answer: yes, when a needed detail is missing.** One question raised right answers from 2% to 51% on maths and from 12% to 49% on programming. Rewording the same
drafts gave 3% and 11%, no clear gain. Asking wins because it brings in new information. That was expected, so the size matters more than the win.

## Result

Every draft lacks one detail that the answer needs. Each task got every version. Qwen3.5 4B answered. Ranges are 95%.

| Version | Maths (120) | Programming (97) |
|---|---:|---:|
| As written | 2% (0-6) | 12% (7-20) |
| **Reworded**, nobody asked | 3% (1-8) | 11% (6-19) |
| **One question** | **51%** (42-60) | **49%** (40-59) |
| Detail always given (best possible) | 84% (77-90) | 71% (61-79) |
| The app today (asks only when it decides to) | 50% (41-59) | 16% (10-25) |

The six main tests, corrected together:

| Comparison | Set | Won / lost | Difference in points | Corrected p |
|---|---|---:|---:|---:|
| One question against reworded | Maths | 59 / 2 | **+48** (38 to 57) | 8.2e-15 |
| | Programming | 39 / 2 | **+38** (28 to 48) | 2.4e-9 |
| Reworded against as written | Maths | 2 / 0 | +2 (0 to 4) | 1.0 |
| | Programming | 4 / 5 | -1 (-7 to 5) | 1.0 |
| One question against as written | Maths | 59 / 0 | +49 (41 to 58) | 2.1e-17 |
| | Programming | 37 / 1 | +37 (28 to 47) | 1.1e-9 |

Against the rules fixed in advance:

- **"One question helps more than rewording" passes on both sets** (p under 0.05 and at least 10 points).
- **"Rewording helps" does not pass** on either set. Both ranges stay below 10 points, so we can say **at most a small gain** for these drafts.

### What limits asking

The question often misses. It was about the missing detail in 69 of 120 maths drafts (58%) and 57 of 97 programming drafts (59%). That is most of the distance between "one question" and "detail always given".
A miss counts as the draft as written, because the simulated user can't help.

### What rewording did wrong

On programming it sometimes filled the hole with a guess. "Find a measurement of a cone" became "calculate the surface area" (the user meant the volume). "Characters which have
certain index values" became "a list of indices" (the user meant the odd ones). It also won sometimes: "an a followed by some b's" became "one or more", which was right.

### The app today

On maths the app asked about 96 of 120 drafts and did as well as a question on every draft. **On programming it asked about only 3 of 97**, so most of the possible gain is lost there.
This was improved afterwards, see [asking about code](asking-about-code.md); the numbers here are from before.
This does not show that it should always ask: no complete drafts were tested here, and needless questions annoy people.

## Does it hold up?

**With another answering model** (Ministral 3 3B, exploratory):

| Version | Maths | Programming |
|---|---:|---:|
| As written | 3% | 15% |
| Reworded | 4% | 9% |
| One question | 49% | 45% |
| Detail always given | 78% | 68% |

One question against reworded: +45 points (36 to 54) on maths and +36 (26 to 46) on programming.

**With a stricter judge of the questions.** Claude decided by hand which questions were about the missing detail. Ministral 3B, which misses many real hits, gives a lower count:

| | Hits, by hand | Hits, Ministral | One question against reworded, with Ministral's hits |
|---|---:|---:|---:|
| Maths | 69 of 120 | 45 of 120 | +30 points (22 to 38) |
| Programming | 57 of 97 | 55 of 97 | +36 points (26 to 46) |

So the conclusion stays, but the maths gain depends on who judges the questions: about 30 to 48 points.

## What went wrong

- **The first way of sending the reply failed.** The pilot added "Question: ... My answer: ..." below the draft. The model then often answered the question and not the task, and maths scored
  10%. Now the detail itself is added to the draft, as in the app. This was changed on development data. It is also a practical lesson: **put the reply into the prompt, don't append the conversation.**
- **No local model judged the questions well enough.** The best agreed with 59 of 70 hand labels (84%), and the rule was 90%. So the labels were made by hand, before any final answer existed.
- **The cross-check had a bug, found after the final run.** It left out all tasks on which the two judges disagreed (30 on maths, 18 on programming) and so showed +37 on both sets.
  The report was fixed. No model was run again, and the main results did not change.
- **Some maths answers were cut off** at 1,500 tokens and count as wrong: 19 as written, 22 reworded, 14 with a question, 7 with the detail. A model that lacks a fact tends to go round in circles.

## Limits

- **Every draft lacks exactly one important detail.** For complete drafts, or drafts that are only messy, this says nothing. [An earlier test](prompt-test-set.md) covers those.
- **The question writer was told that something is missing.** Noticing that is a harder job. Only "the app today" includes it.
- **The user is simulated**, always answers, and always knows. The effort of answering is not counted.
- **"One question" follows from the hit rate.** A hit gets the same answer as "detail given", a miss the same as "as written". Partly right questions count as full hits.
- **Claude chose the programming details to remove and labelled the questions.** One reader, no second opinion. The labels are saved so that others can check them.
- Small models (3B and 4B) and two public test sets, which the models may have seen in training. A large model may guess missing details better.
- Three ways of rewording were tried on development data. Another one could do better, but it still wouldn't know the detail.

## What is new here

That missing details hurt and that asking helps was known ([papers in the plan](study-plan.md#what-is-already-known)). In the seven papers we read, none compared asking with rewording
**without new information**, on the same incomplete drafts, with answers checked by code. This study does that, on a small scale. It was not a full literature review.

## Choices made on development data

Right answers from Qwen3.5 4B, before anything ran on the final part. Hits are counted by Ministral.

| Version | Maths (120) | Programming (62) |
|---|---:|---:|
| As written | 10 | 2 |
| Reworded by the app's editor | 6 | not used |
| Reworded by the untrained editor | 7 | 4 |
| Reworded, "rephrase and expand" (**used**) | 7 | 5 |
| Question by our trained model | 42 (47 hits), **used** | 19 (29 hits) |
| Question by the untrained model | 34 (35 hits) | 21 (36 hits), **used** |
| Detail always given | 90 | 37 |

## Everyday requests: ready, not judged

40 vague requests from [IN3](https://huggingface.co/datasets/hbx/IN3) are answered in the three versions, as A, B and C in random order. The question was about one of the listed wishes in 34 of 40.
**No human choices have been collected.** Before using them:

- For the 6 misses, "one question" and "as written" had the same prompt. Their answers still differ a little, by chance. Those pairs should count as ties.
- Ministral played the user here and nobody checked its matches by hand. Two answers (both reworded) were cut off.
- How to judge them is in the [plan](study-plan.md#everyday-requests-for-people-to-judge-later).

## Rebuild the tables

From the saved data, without a model:

```bash
npx tsx training/towers/ask-study-run.ts report final
```

That gives the result, the six tests, the second model and the cut-off counts. The stricter judge:

```bash
MATCHER=ministral-3:3b npx tsx training/towers/ask-study-run.ts report final
```

The development table:

```bash
MATCHER=ministral-3:3b npx tsx training/towers/ask-study-run.ts report dev
```

To run it all again, see the commands at the top of [ask-study-run.ts](../training/towers/ask-study-run.ts). Answers can differ slightly, because several are written at the same time.

## Files

- In the repository: the [removed details](../training/towers/ask-study-gaps.jsonl), the [hand labels](../training/towers/ask-study-labels.jsonl), and the scripts
  [ask-study-data.ts](../training/towers/ask-study-data.ts) and [ask-study-run.ts](../training/towers/ask-study-run.ts).
- Not in the repository, in `training/data/exports/ask-study/`: tasks, texts, answers, the frozen choices, a copy of the plan as first written and as frozen, and the everyday sheet with its key.
  Git ignores this folder. A copy is in `/mnt/d/router-data/ask-study/`; without one of the two the tables can't be rebuilt.
- The frozen plan has SHA-256 `bbe8f157...`, the same as [study-plan.md](study-plan.md) now. Its outline of Study 2 is out of date: that study has [its own plan](study-2-plan.md).
- Sources: GSM8K (MIT), sanitized MBPP by Google Research (CC BY 4.0, changed: one detail removed, function renamed), IN3 (Apache 2.0).
