# Does improving a prompt make the answer better?

Date: 2026-12-28. This is a test set for the prompt optimizer. Each task has a clear prompt, weak versions of it, and an answer that code can check,
so a rewrite is judged by whether the final answer is right and not by how the prompt reads.

**Short answer: ask for what is missing.** A draft with one fact left out scores 5%. Adding the fact brings it to 89%. The first optimizer
asked about 4 to 6 of 100 such drafts. After a change, right answers on maths drafts with a gap rose from about 10% to about 50%. Tidying a messy draft
that has every fact made no clear difference.

## The set

Tasks come from Microsoft's [Lost in Conversation](https://arxiv.org/pdf/2505.06120) data (CDLA Permissive 2.0), pinned by revision and hash.

| Tasks | Development | Final check | How an answer is checked |
|---|---:|---:|---|
| Maths word problems | 54 | 49 | The final number |
| Tool calls | 64 | 41 | Function names and accepted argument values |
| Python functions | 48 | 52 | Public tests, run in a sandbox with no network or access to files |

| Version | What the user sends |
|---|---|
| Clear | The original prompt |
| Loose | The same request as short fragments, in order |
| Messy | The fragments with small talk, typos and, except for tool calls, the request buried in the middle |
| Missing | The messy draft with one fact left out. Maths and tool calls only: 100 development drafts and 81 for the final check |

The answer format, tools and function signature are the same for every version. The final-check half was run once, for the first trained model.

## Results on the development half

Qwen3.5 4B (4-bit) answered everything on the laptop, with no paid calls. Every number is the share of answers that passed.

| Prompt sent | All | Maths | Tool calls | Python |
|---|---:|---:|---:|---:|
| Clear | 84% | 93% | 92% | 65% |
| Loose | 77% | 93% | 88% | 46% |
| Messy | 78% | 87% | 91% | 52% |
| Messy, plus one fixed sentence ("may be messy, use every detail") | 75% | 81% | 88% | 50% |
| Messy, rewritten by the optimizer with Qwen 2B | 75% | 81% | 89% | 48% |
| Messy, rewritten by the optimizer with Qwen 4B | 77% | 83% | 91% | 52% |
| Loose, rewritten with Qwen 2B | 77% | 85% | 83% | 58% |
| Loose, rewritten with Qwen 4B | 78% | 93% | 88% | 48% |

| Drafts with a missing fact (100) | All | Maths | Tool calls |
|---|---:|---:|---:|
| Sent as they are | 5% | 4% | 6% |
| Through the optimizer, Qwen 2B | 9% | 12% | 6% |
| Through the optimizer, Qwen 4B | 10% | 8% | 13% |
| Fact always supplied | 89% | 88% | 90% |

- **Messy wording costs little here.** (On the final-check half it cost clearly more, mostly on Python; see the end of this page.) Clear prompts beat loose ones by 22 tasks to 10 (p 0.050) and messy ones by 19 to 9 (p 0.087). Neither passes 0.05,
  and several comparisons were made.
- **No rewrite was clearly better than its draft.** The closest was against it: Qwen 2B on messy drafts won 4 tasks and lost 10 (p 0.18).
- **A missing fact is what breaks an answer.** The model usually guessed a number instead of saying that something was missing.

## Why the optimizer fell short

This describes the optimizer as first measured. The next section has the fix.

1. **It almost never asks.** Its first check asks only when a draft points to material that is not there ("fix this file") or has no subject. It was never
   told to look for a missing price or age. Qwen 2B asked about 4 of 100 incomplete drafts and Qwen 4B about 6.
2. **Its questions often miss.** Several asked for something other than the missing fact, or for something already in the draft. The 2B editor also asked
   needlessly on 9 of 166 messy drafts, and the 4B editor on 4.
3. **It throws away good rewrites.** On messy drafts it fell back to the basic edit for 53 of 166 with Qwen 2B and 97 with Qwen 4B. The guard wants exactly
   the same digits, so "18000" written as "18,000", a "Day 1" heading or a numbered list counts as dropped numbers. Sentences with "only" or "never" must
   survive word for word. In 12 rejected rewrites read by hand, most had kept every fact, but one had really broken an example, so a guard is still needed.

## Limits

- One small answering model. A stronger one may cope better with messy text and may ask by itself.
- The answer format asks for a final number or call, which pushes the model to guess when a fact is missing.
- The optimizer sees only the draft, not the answer format or tools.
- "Fact always supplied" is a ceiling: it assumes a perfect question every time. The optimizer rows also supply the fact after any question, even one that
  missed, so they flatter it.
- Many tool-call drafts lose a whole extra request ("also do it for 10 years"). Nobody could notice that from the draft. Judge asking on maths first.
- Small talk and typos were added by rules, not written by real users.
- The tasks are public, so models may have seen them in training. That affects all versions of a task alike.
- Some checks are strict: "substance A" fails where "A" was expected. This also applies to every version.

## After the change (2026-12-29)

The optimizer changed in two ways ([decision 0049](decisions/0049-ask-for-missing-facts.md)): it looks for a missing value in everyday calculations, and
its guard compares facts instead of exact text.

| Drafts with a missing fact | Before | After |
|---|---:|---:|
| Maths (52), Qwen 2B editor | 12% | **48%** |
| Maths (52), Qwen 4B editor | 8% | **52%** |
| Tool calls (48), Qwen 2B / 4B | 6% / 13% | 13% / 15% |

Both maths gains are clear (20 won and 1 lost, 24 won and 1 lost, p under 0.001). They flatter the optimizer, because the test supplies the fact after
any question. Counting only questions that a hand check found on target, the maths scores are about **38%** and **46%**.

| | Before | After |
|---|---:|---:|
| Questions on incomplete maths drafts, 2B / 4B | 4 / 2 of 52 | 25 / 29 of 52, about 20 / 26 on target |
| Questions on complete messy drafts, 2B / 4B | 9 / 4 of 166 | 18 / 13 of 166 |
| Rewrites thrown away on messy drafts, 2B / 4B | 53 / 97 of 166 | 28 / 48 of 166 |
| Right answers on complete messy drafts, 2B / 4B | 75% / 77% | 75% / 80% (no clear change) |

- **It still misses about half of the gaps**, and it now asks needlessly on 8% to 11% of complete messy drafts, up from 2% to 5%.
- **Keeping more rewrites did no clear good or harm.** Messy drafts still score about the same with or without a rewrite.
- **Some rewrites change the meaning in ways no number check can see.** One dropped Tokyo from a list of cities, one turned "the rest of the week" into
  "three days", and one swapped which group was twice as large. Read a rewrite before using it.
- The vague-draft evaluation did not change: 13 of 16 and 6 of 8 vague drafts got a question, and no complete one did.
- The new check was tuned on these same drafts, so expect lower numbers on new ones. The final-check half was not used for this change.

## What to do next

A 4B model asks well but misses half of the gaps, and its rewrites sometimes lose facts. Those are the two targets if it is fine-tuned: find the missing
fact, and keep every fact. Nicer wording is not a target, because it did not improve answers.

This was done on 2026-12-29: see [our own prompt model](prompt-model.md). It also has the results of the final-check half, which was used once for that
model. On it, messy drafts did score clearly lower than clear prompts (74% against 87%, p 0.001), mostly on Python (42% against 77%).

## Reproduce

Needs `data.json` from the pinned revision (see `prompt-set-data.ts`), Ollama and `bwrap`. Built data stays in the git-ignored `training/data/exports/prompt-set/`.

```bash
npx tsx training/towers/prompt-set-data.ts
export OLLAMA_ORIGIN=http://127.0.0.1:11435
E4=qwen3.5:4b-q4_K_M; E2=qwen3.5:2b
for e in $E2 $E4; do npx tsx training/towers/prompt-set-run.ts rewrite dev $e; done
npx tsx training/towers/prompt-set-run.ts answer dev $E4 clear loose messy missing care-messy told-missing {$E2,$E4}/{loose,messy,missing}
npx tsx training/towers/prompt-set-run.ts report dev
```

The "before" rows need the optimizer from commit 1901456. For the "after" rows, set `EDITOR_TAG=+ask` for both `rewrite` and use names such as
`$E2+ask/missing` in `answer`.
