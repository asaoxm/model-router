# ModelRouter: choosing a model and improving a prompt, for models that nobody has tested yet

Final-year project report, draft of 31 December 2026. Every number links to the page that explains it. Nothing here needed a paid model call.

## Summary

People who use AI models face two questions: **which model should I use**, and **is my prompt good enough?** New models appear every week, so any fixed answer is soon out of date.

ModelRouter is a gateway and a guide that runs on one laptop. It suggests a model from about 1,300 local and cloud models, improves the prompt, asks when a needed detail is
missing, and finds new models by itself. It does not control the user's coding agent. It helps through the prompt only.

The two studies found:

1. **Asking beats rewording.** On drafts that lack one needed detail, one question raised right answers from 2% to 51% on maths and from 12% to 49% on programming. Rewording gave 3% and 11%.
2. **A new model can be placed from its public listing, but that did not improve suggestions.** The estimate misses the later score by 3.8 points on average, against 5.6 for the release
   date alone. In 72 test picks, it led to the same choice as waiting for the score.

Many other ideas failed. They are in [What did not work](#what-did-not-work), because they shaped the design.

## 1. The problem

- **Choosing.** A model's price, size and age are public on day one. Good test results come weeks later, or never.
- **Cost.** A coding agent rereads its work at every step. A task that looks like a $0.02 question [really cost up to $1.17](../decisions/0048-agent-task-estimates.md).
- **Prompts.** Most tools offer to "improve" a prompt by rewording it. If the prompt lacks a fact, rewording can't supply it.

**Questions of this project**

| | Question | Answer |
|---|---|---|
| Q1 | When a detail is missing, does asking help more than rewording? | Yes, by 38 to 48 points (30 on maths with a stricter judge) |
| Q2 | Can a model be scored on its release day, and does that lead to better suggestions? | It can, roughly. It did not improve suggestions |
| Q3 | Does the text of a task show which model it needs? | Hardly, in our tests on coding |

## 2. Earlier work

- **Asking for missing details** is known to help: [Ambig-SWE](https://arxiv.org/abs/2502.13069), [CLARITI](https://arxiv.org/abs/2604.14624), [QuestBench](https://arxiv.org/abs/2503.22674).
  In the seven papers we read, none compared asking with rewording *that adds no information*, on the same drafts, with answers checked by code. See the [study plan](../study-plan.md#what-is-already-known).
- **Predicting later models from their release date** was done [in 2025](https://arxiv.org/abs/2502.15850). **Routing to models never seen before** also exists, mostly after a few measured answers. We found no
  earlier study of whether such a guess beats waiting for a score. See [earlier work](../earlier-work-new-models.md).

A close 2026 paper, [Shift, Stretch, Predict](https://openreview.net/forum?id=EMIfzYfLoP), has been read only as an abstract. It must be read in full before this report is final.

This was a limited search, not a full literature review. We say "we found no earlier study", not "we are the first".

## 3. The system

```
 draft ──► is a detail missing? ──► one question ──► improved prompt ──► copy to an agent, or run it
   │                                                                          
   └────► kind of work, limits ──► ability, price, access ──► three picks: best, best value, free
                                          ▲
             daily check of public lists ─┘   (new models, prices, scores)
```

| Part | How it works | Details |
|---|---|---|
| **Picks** | Predicts the chance of a right answer and the cost, then takes the best value. Same input, same answer | [Value routing](../value-routing.md) |
| **Missing details** | One small local model runs up to two checks. Code decides which ones apply and tests some answers | [Everyday](../everyday-gaps.md), [code](../asking-about-code.md) |
| **Prompt editor** | Our fine-tuned Qwen3.5 4B. Code rejects a rewrite that loses a number, name or limit | [Prompt model](../prompt-model.md) |
| **New models** | Plain code reads fixed public lists daily. Risky changes wait for the owner | [New models](../new-models.md) |
| **Guide** | One page from rough idea to finished prompt and model | [Guide](../guide.md) |
| **Privacy** | Prompts are not logged. Tasks are saved only for people who agree, and can be deleted | [Friends](../friends.md) |

Two rules run through the design:

- **A small model may suggest, and code decides.** It must quote the draft or the web page, and code checks the quote.
- **Estimates are marked as estimates** and are held back on purpose, so an untested model can't win because of a lucky guess.

## 4. Study 1: ask or reword?

Rules fixed before the final run: [plan](../study-plan.md). Full results: [ask or reword](../ask-or-reword.md).

**Method.** 120 maths and 97 programming tasks. Each draft lacks one needed detail and has typos and small talk. Every task got every version. Qwen3.5 4B answered, and code checked the answers.
A simulated user knows only the missing detail, and gives it only if the question is about it.

| Version | Maths | Programming |
|---|---:|---:|
| As written | 2% | 12% |
| Reworded, nobody asked | 3% | 11% |
| **One question** | **51%** | **49%** |
| Detail always given | 84% | 71% |

- **One question against reworded:** +48 points on maths (95% range 38 to 57) and +38 on programming (28 to 48). Both corrected p values are under 0.001.
- **Rewording against as written:** no clear gain. At most a small one for such drafts, because both ranges stay below 10 points.
- A second answering model (Ministral 3B) shows the same pattern: +45 and +36.
- **What limits asking is the question.** 58% and 59% of the questions were about the missing detail.
- **The maths gain depends on who judges the questions.** Claude judged them by hand. With a stricter local model as judge, the gain is 30 points on maths and 36 on programming.

**What we changed because of it.** The app asked about only 3 of the 97 programming drafts. After [a new check](../asking-about-code.md), it asked on 29 of 40 new drafts, up from 3. 24 of these questions were about the missing
detail. It asked needlessly on 3 of 80 complete drafts and 2 of 24 ordinary coding requests. The last one missed our target of 5%.
Our own rule said to drop the change in that case. We kept it, because the old version also asked needlessly on 2 of the 24.

## 5. Study 2: scoring a model on its release day

Rules fixed before the first result: [plan](../study-2-plan.md). Full results: [scoring new models](../scoring-new-models.md).

**Method.** 139 models released from July 2025 to December 2026. Each was guessed only from models released at least 30 days before its month, and compared with the score
that Epoch AI published later. Scores run from 134 to 176.

| Guess from | Average miss, in points |
|---|---:|
| **Our estimate** (date, price, size, reasoning) | **3.8** |
| Previous model of the family or maker | 5.7 |
| Average of the 10 nearest prices | 7.6 |
| Release date alone (added afterwards) | 5.6 |
| Date and price only (added afterwards) | 3.4 |

- **Clearly better than both simple rules** set in advance (corrected p 0.0007 for each). The stated 80% range held 80% of the scores.
- **Price adds information to the date. Size and the reasoning flag added nothing we could measure.**
- **No gain in suggestions.** The app's picks equalled those of someone who waits, in 72 of 72 cases, because it caps estimates. Without the cap, picks were better 8 times and worse 19 times.
- It guesses the strongest models too low: Claude Opus 5.6 at 164, later scored 176.

**The part that looks forward** has begun. [Ten dated guesses](../../fixtures/day-one-predictions-2026-12-30.jsonl) are saved and will be scored when 20 such models have a published score. One will not be counted, because its data came from [a list we no longer read](../decisions/0058-no-openrouter-list.md).

## What did not work

| Idea | What happened |
|---|---|
| Reading a coding issue to choose the model | Hardly better than each model's average ([423 real issues](../hard-coding-test-set.md)) |
| Let a cheap model start, and hand over if it looks lost | The first steps say little: AUC 0.56 to 0.60 after three steps, where 0.50 is a coin toss ([test](../agent-first-steps.md)) |
| A local model as judge of finished work | AUC 0.55 to 0.58, where about 0.80 is needed ([test](../agent-judge.md)) |
| Several small models vote | The best vote got 337 of 528 right, one 4B model alone 328. No clear difference, at four times the size ([test](../routerlm-agreement.md)) |
| Rewording prompts before routing | Changed the best model on 1 of 72 prompts ([test](../routerlm-route-or-rewrite.md)) |
| Prompt model, versions 2 and 3 | Found fewer gaps than version 1: 81 and 77 against 88 of 120 ([why](../prompt-model.md#version-2-trained-not-used)) |

**Two lessons.** Read by hand what a model misses *before* training again: 19 of version 1's 32 misses could not be noticed by anyone. And a task's text is a weak signal, while price, published ability and the
kind of work are useful ones.

## 6. Limits

- **No outside users yet.** Everything was tested on public data, made-up drafts and automatic checks. A trial with people is prepared but has not started.
- **Claude, an AI assistant, wrote most of the code, made many of the test drafts and labelled questions.** Where one reader judged, the pages say so. A person should check a sample.
- The studies use small local models for answers. Larger ones may guess missing details better.
- Public test sets may be in the models' training data.
- Study 2's method was designed with the scores in view. Only the forward part is free of that.
- Messy everyday drafts still get needless questions: 3 of 32 in the [last check](../decisions/0059-tidy-before-asking.md), against 2 of 64 for tidy ones.
- Everyday help depends on our prompt model, which is a [separate download](https://huggingface.co/asaoxm/router-prompt-4b-v1-GGUF). Without it, a new user is rarely asked about everyday requests: [3 of 32 missing details, against 30](../publishing.md#what-a-new-user-gets-without-our-model).
- The app's word rules know English only.
- "No known mistake" in a suggestion doesn't prove that the best model was picked.

## 7. What comes next

1. A trial with real people: 40 everyday requests, already answered in three versions, wait for blind judging.
2. Score the dated guesses of new models as results appear.
3. Compare the full estimate with the simpler one (date and price) on those new models.

## Repeat the tables

Each command needs only saved data and calls no model. The data is described on the linked pages.

| Table | Command |
|---|---|
| Study 1 | `npx tsx training/towers/ask-study-run.ts report final` |
| Study 2 | `npx tsx training/towers/place-study-run.ts /mnt/d/router-data/watch/2026-12-30` |
| Study 2, added comparisons | `npx tsx training/towers/place-study-extra.ts /mnt/d/router-data/watch/2026-12-30` |
| Finding new models | `npx tsx scripts/check-new-models.ts /mnt/d/router-data/watch/2026-12-30` |
| Suggestions | `npx tsx scripts/check-recommendations.ts dev` |

Setting it up: [one page](setup.md). Showing it: [demo script](demo.md).

**Data:** Epoch AI (CC BY 4.0), models.dev (MIT), GSM8K (MIT), sanitized MBPP by Google Research (CC BY 4.0, changed), IN3 (Apache 2.0). Other sources are named on the linked pages.
