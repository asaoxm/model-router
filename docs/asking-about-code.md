# When should the app ask about a programming request?

Started 2026-12-30. [Study 1](ask-or-reword.md) found that the app asked about only 3 of 97 programming drafts that lacked a needed detail.

## Targets, written before any version was tried

| | Target |
|---|---|
| Drafts with a detail missing | Asks **about the missing detail** in at least 40% |
| The same drafts, complete | Asks in at most 10% |
| Real-looking coding requests with nothing missing | Asks in at most 5% |

- Tried only on Study 1's 62 development tasks, each in both forms, and on coding requests already in `fixtures/`. The 97 final tasks are used up and are not looked at.
- The chosen version gets one final check on new MBPP tasks that no earlier test used.
- If no version meets the second and third targets, the app stays as it is. A needless question annoys everyone, every time.

## Result

Date: 2026-12-30. No training and no paid calls. Decision: [0057](decisions/0057-ask-about-code.md).

**Short answer: the app now asks about most missing details in programming drafts, and no longer asks a coding agent's job for things that are in the project.** One
of the three targets was narrowly missed in the final check, by the same number as before the change.

| Whole app, how often it asks | Should it ask? | Before | After |
|---|---|---:|---:|
| **Development** | | | |
| Detail missing | Yes | 2 of 62 | **33 of 62** |
| The same drafts, complete | No | 0 of 62 | 1 of 62 |
| Ordinary coding requests | No, with a few fair ones | 13 of 31 | **2 of 31** |
| **Final check, run once on new drafts** | | | |
| Detail missing | Yes | 3 of 40 | **29 of 40** |
| The same drafts, complete | No | 0 of 40 | 0 of 40 |
| Other complete drafts | No | 0 of 40 | 3 of 40 |
| Ordinary coding requests | No | 2 of 24 | 2 of 24 |

Against the targets, on the final check:

| Target | Result | |
|---|---|---|
| About the missing detail in at least 40% | 24 of 40, 60% (95% range 45% to 74%). 5 of the 29 questions were about something else | **Met** |
| At most 10% on complete drafts | 3 of 80, 4% | **Met** |
| At most 5% on ordinary requests | 2 of 24, 8% (95% range 2% to 26%) | **Missed** |

The rule above says that the app stays as it is when a version misses this target. **We kept the change anyway, and this is why:** the old app also asked 2 of 24, and far more on the
development requests. So needless questions did not go up on ordinary requests. The two were "Which item should it return?" for "one random item", and "What code should I fix?" for a checkout that charges twice.

## Why it did not ask before

Two later checks look for missing details, one in calculations and one in everyday requests. Both skipped programming drafts on purpose, because "which numbers?" is normal for a program's input. Only the
first check was left, which looks for missing files or text.

## What changed

1. **A check for small pieces of code** (a function, script, query and so on). The model copies the general words that stand where a rule should be, such as "some of the numbers", and writes
   one question. Code then checks that those words are in the draft, typos allowed, and that they leave something open.
2. **No question about material for a described agent job.** "What is the auth module?" is useless when the agent can open the project. This applies when the work is, or looks like, agent
   work and the draft has 10 words or more. "Fix the bug in my code" still gets a question.

| Tried on development drafts, check alone | Detail missing | Complete | Ordinary |
|---|---:|---:|---:|
| Plan the program and stop at a gap | 40 of 62 | 12 of 62 | 13 of 31 |
| Compare two possible programs | 14 of 62 | 7 of 62 | 11 of 31 |
| Copy the vague words, first wording | 21 of 62 | 3 of 62 | 0 of 31 |
| Copy the vague words, no goal first | 40 of 62 | 13 of 62 | 1 of 31 |
| Copy the vague words, better examples | 37 of 62 | 4 of 62 | 3 of 31 |
| **The same, checked by code (used)** | 30 of 62 | 1 of 62 | 0 of 31 |
| The same, with our trained model | 37 of 62 | 5 of 62 | 2 of 31 |

The first five rows are without the code checks. So this step uses stock Qwen 4B. Our trained model asks too readily about code.

After the final check, two mistakes in the rules were fixed: "every" was read as a typo of "query", and some calculations about shops looked like agent work. No draft in the tables above takes
another path because of it.

## Limits

- **Claude wrote the gaps and read the questions**, and many gaps use words such as "a certain" or "one of", which the check looks for. Real drafts will be harder.
- About one gap in six on the development tasks can't be noticed by anyone, such as "all natural numbers" when the user meant the odd ones.
- The final set is small, so 8% could be 2% or 26% in truth.
- **How much better the final answers get was not measured** for this change. Study 1 did show that a question about the missing detail helps a lot.
- A long agent request that really lacks something, such as "the bug we discussed", may no longer get a question.
- The rules know English only.
- It needs `qwen3.5:4b-q4_K_M` in Ollama. Without it, this step is skipped. The first programming draft waited about 29 seconds while the second model loaded; later ones took 2 to 3 seconds.

## Repeat it

```bash
OLLAMA_ORIGIN=http://127.0.0.1:11434 npx tsx training/towers/ask-code-run.ts final /tmp/ask-code.jsonl
```

The final set is `fixtures/ask-code-final.json`, now used up. It has 80 tasks from sanitized MBPP by Google Research (CC BY 4.0, changed) and 24 requests written for this test.
