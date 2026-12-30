# Study plan: ask or reword, and placing new models

Written: 2026-12-30 18:44 UTC, **before any model was run for this study**. Changes after that are listed under [Changes](#changes), with the time and the
reason. Results go in [ask or reword](ask-or-reword.md), not here.

## Study 1: does one question help more than rewording?

**Question.** A draft prompt lacks one detail that the answer needs. Does asking the user one question give more right answers than rewording the draft?

**What we expect.** Asking should win, because an answer brings in new information and rewording can't. So a win alone is not the finding. What we want to know is
**how large** the difference is, **how often one question hits the missing detail**, and **whether rewording does anything** for such drafts.

### What is already known

| Paper | What it did | Reworded without new information? |
|---|---|---|
| [Ambig-SWE](https://arxiv.org/abs/2502.13069) (ICLR 2026) | 500 GitHub issues, shortened by GPT-4o. An agent that may ask a simulated user solves up to 74% more than one that may not | No |
| [CLARITI](https://arxiv.org/abs/2604.14624) (2026) | Trains an 8B model to ask about such issues. As good as GPT-5's questions with 41% fewer of them | No |
| [Small model resolves ambiguity](https://arxiv.org/abs/2604.23263) (2026) | A 1B model adds two readings to a prompt. A plain "rephrase" gave no gain (61.1 against 61.6), its own method 68.6 | Yes, but nobody is asked anything, and the prompts are ambiguous and not incomplete |
| [QuestBench](https://arxiv.org/abs/2503.22674) (NeurIPS 2025) | Problems that lack exactly one fact. Models pick the right question from a list: 40-50% on logic and planning | No. The question is judged, not the final answer |
| [IN3](https://arxiv.org/abs/2402.09205) (2024) | Everyday requests with their missing details, and a 7B model that asks about them | No |

A search found two more that are close:

- [Less back-and-forth](https://arxiv.org/abs/2605.20149) (2026) compares raw prompts, a checklist rewrite and clarifying questions. The rewrite scored best (7.50 of 8,
  against 6.67 for questions), but it **added missing details**, and the author graded the answers.
- [Does one question suffice?](https://arxiv.org/abs/2612.17115) (December 2026) compares kinds of questions for incomplete programming tasks. It has no reworded version.

**What ours adds.** In these seven we found no test of asking against rewording *without new information*, on the same incomplete drafts, with answers that code
checks. We do that with small local models. The idea that missing details hurt, and that asking helps, is not new. This was a reading of these papers and two searches, not a full review.

### The versions

Every draft has exactly one needed detail removed, plus small talk and typos.

| Version | What the answering model gets |
|---|---|
| **As written** | The draft |
| **Reworded** | The draft after a rewrite. The rewriter never sees the missing detail and may not ask |
| **One question** | The draft, one question about it, and the user's answer |
| Detail given (ceiling) | The draft and the missing detail, as if every question were perfect |
| The app today | The real optimizer: a question if it decides to ask, otherwise its rewrite |

- The first three are the study. The last two are for reference.
- **The question is always asked**, on every draft, and the model that writes it is told that something is missing. This measures what a question is worth, not whether a model notices
  that it should ask. "The app today" includes noticing.
- **The user is simulated.** The user knows only the removed detail. If the question is about it, the user replies with it, word for word. If not, the user replies
  "Not sure, please go ahead without it." So a question that misses gets nothing. Earlier pages in this repository gave the fact after any question, which flattered asking.
- A local model decides whether a question is about the detail. It is checked against labels by hand on development questions, made without seeing whether the final answers
  were right. It has to agree on at least 90%.
- The answer format is the same for every version.

### The tasks

| Tasks | Source | Development | Final | How an answer is checked |
|---|---|---:|---:|---|
| Maths | The [second maths test](prompt-model.md#version-2-trained-not-used), from GSM8K test questions (MIT) | 120, used before | 120, **never used** | The final number |
| Programming | New, from sanitized MBPP (CC BY 4.0) | about 50 | about 100 | MBPP's own tests, in a sandbox with no network or files |
| Everyday requests | IN3 (Apache 2.0) | - | 40 | By people, later. No choices are collected now |

- **Programming gaps are cut by hand** (by Claude), before any model runs. Each edit takes one detail out of the description and records what the user would say.
- The function name is replaced by `solve` and the inputs by a, b, c, because names such as `rotate_right` give the detail away. Input and output types are shown.
- A task is kept only if MBPP's own solution passes the renamed tests. No task is dropped because of how a model did on it.
- **Known problem:** our trained editor learned from MBPP descriptions, so it could "restore" a missing detail from memory. It is not used on programming tasks in the main comparison.

### Choices made on development data only

1. **Is there anything to gain?** The ceiling must beat "as written" by at least 20 points on a set. Otherwise that set is reported as unsuitable, and its final part is not run.
2. **Rewording gets a fair chance.** Three rewriters are tried: the app's editor, the untrained editor, and a free instruction to rephrase and expand (after
   [Rephrase and Respond](https://arxiv.org/abs/2311.04205)). The one with the most right answers on development data goes to the final part. On programming the first is left out.
3. **So does asking.** Two question writers are tried, our trained model and the untrained one. The one whose questions hit the detail most often is used.
4. The answering model is Qwen3.5 4B. One model of another family repeats the study, so that the result does not hang on one model.

Then the choices and the hash of this page are saved in a freeze file. The final run refuses to start without it.

### Measures and statistics

- **Main measure:** share of right answers. A cut-off or unreadable answer is wrong.
- **Also reported:** questions that hit the detail, rewrites thrown away by the guard, and wins and losses for each pair of versions.
- Shares get 95% Wilson intervals. Pairs of versions get the exact McNemar test, because every task gets every version. The difference in points gets a seeded bootstrap interval.
- **Six main tests**, corrected together with Holm: for maths and for programming, one question against reworded, reworded against as written, and one question against as
  written, all with Qwen3.5 4B. Everything else is exploratory and labelled so.

### Sample size

The chance of finding a real difference, by simulation, at the strictest Holm step (p under 0.0083):

| Won / lost by the better version | 100 tasks | 120 tasks |
|---|---:|---:|
| 20% / 5% (15 points) | 62% | 73% |
| 25% / 5% (20 points) | 87% | 93% |
| 30% / 5% (25 points) | 96% | 99% |

So differences of 20 points or more will be found, and differences of about 10 points will often be missed.

### Rules, fixed now

- **"One question helps more than rewording"** needs a corrected p under 0.05 and a gain of at least 10 points, on both sets. If only one set passes, the claim is for that set only.
- **"Rewording helps"** needs a corrected p under 0.05 for reworded against as written.
- **If rewording shows no clear gain**, that alone doesn't prove that it does nothing. We only say "at most a small gain" if the whole 95% interval is below 10 points.
- The final part is run once. If a bug forces a second run, both runs are reported.

### Everyday requests, for people to judge later

- 40 vague requests from IN3's test part, chosen by hash. IN3 lists the missing details of each request, with options. The simulated user has one option picked at random for every detail.
- The three versions are answered by the same local model. The answers are shown as A, B and C in random order, and the key is kept in another file.
- A judge sees the request and what the person really wanted, and picks the best and the worst answer. They don't see questions or rewrites.
- Later: at least 3 judges for each request, majority vote, a sign test on requests, and agreement between judges. With 40 requests, 28 against 12 gives p 0.017.
- Judges will see that one answer fits the wishes better, because it was told about one of them. That is the effect being measured, but it also means that the versions can't be hidden completely.

### Known limits before we start

- One detail is missing from each draft, and it always matters. Real drafts lack several, or none.
- The simulated user is always willing and always knows. The cost of being asked is not measured.
- The small talk and typos come from rules. One person's judgment (Claude's) decided what to cut from the programming tasks.
- GSM8K and MBPP are public, so models may have seen them. That raises all versions, and can hide a gap when a model remembers the whole task.

## Study 2: placing a model on its release day (outline)

**Question.** When a new model comes out, with only its published facts and few or no scores, how well can the router place it among the models it knows?

- **Looking back.** For each past release, hide everything dated on or after its release day: its scores, later models and later results. Predict its ability from what was
  public that day, then compare with what became known later. A score without a date can't be used, because it could leak the future.
- **Looking forward.** For models that come out after the method is fixed, save a dated prediction with a hash on the release day. Score it when enough results are out. This
  is the only part that can't be affected by hindsight, and it will be small.

| Measure | Meaning |
|---|---|
| Ability error | Average distance between predicted and later ability, for each kind of task |
| Range check | How often the later ability falls inside the stated range. An 80% range should hold about 80% of the time |
| Points lost | How much worse the router's pick is than the best choice known afterwards, on the same tasks |

- **To beat:** placing every new model at the average of its price group, copying the previous model of its family, and leaving it out until it has scores.
- Models of one family are resampled together, because they are not independent. The number of releases, the cut-off dates and the pass rules must be fixed in this page before the first Study 2 result.
- Status: outline only. Nothing has been run.

## Changes

The text above is as first written. These changes were made on 2026-12-30 20:47 UTC, after the development runs and **before anything was run on the final part**.

1. **How a reply reaches the model (a flaw in the first design).** The pilot sent "Question: ... My answer: ..." after the draft. The answering model then often took that question
   as its task, and maths scored 10% although 47 of 120 questions were on target. The app shows the question and lets the user edit the draft. So now a reply that gives the detail is added to the
   draft, and a question that misses leaves the draft as it was. As a result, "one question" equals "detail given" after a hit and "as written" after a miss. Its score
   depends only on how often the question hits.
2. **Who decides whether a question hits.** Five local models were tried with three instructions, and the best agreed with 59 of 70 hand labels (84%). The rule was 90%, so none is used for the main result.
   Instead Claude labels the final questions by hand, seeing only the question and the missing detail, before any final answer exists. A question counts when the detail answers it at
   least partly; doubtful cases count as misses. Ministral 3B is reported beside it as a stricter check: on 60 fresh questions it had 2 false hits and missed 13 of the real ones.
3. **Room to gain:** 8% to 75% on maths and 3% to 60% on programming. Both sets go ahead.
4. **Rewording:** the free "rephrase and expand" instruction, on both sets. Right answers on development data, for expand / untrained editor / app's editor: maths 7 / 7 / 6 of 120, programming 5 / 4 / not used of 62.
5. **Asking:** the trained model on maths (47 hits against 35 of 120) and the untrained one on programming (36 against 29 of 62), counted by Ministral.
6. **Second answering model:** Ministral 3 3B. With the detail given it had 17 and 18 of 25 right. Phi-4 mini had 17 and 2.
7. **Everyday requests** use the rewriter and the question writer of the maths set. Ministral 3B plays the user there, because each person has several wishes.
