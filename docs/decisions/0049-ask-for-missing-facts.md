# 0049: The prompt optimizer asks for a missing fact

Date: 2026-12-29. Status: accepted. Extends [0033](0033-preservation-checks-sample-size-and-optimizer-gate.md).

## Problem

On the [prompt test set](../prompt-test-set.md), a draft with one fact left out scored 5%, and 89% with the fact. The optimizer asked about 4 to 6 of 100
such drafts. Its guard also threw away 32% to 58% of rewrites of messy drafts, often because "18000" had become "18,000" or a list had been numbered.

## Decision

- **A second question step.** After the existing check, the model tries to solve the draft and names the value it could not find. If there is one, the
  draft comes back unchanged with one question.
- **Only for everyday calculations.** `asksForAmount` needs a number, a request for an amount, and no sign of a program or tool. Without this limit it
  asked on 18 of 64 tool requests and 15 of 48 programming drafts.
- **It always uses `qwen3.5:4b-q4_K_M`**, whichever editor is chosen. Qwen 2B found fewer gaps and often asked for the wrong thing. If the model is not
  installed or the step fails, the rewrite goes on as before.
- **The guard compares facts.** Thousands separators, JSON spacing, list numbers, labels such as "Day 1", and a number written as a word are accepted. A
  limit may be reworded if its kind and at least half of its words remain. Changed, lost or invented digits are still rejected, and so is an added
  `{{placeholder}}`.

## Tried and dropped

| Approach (Qwen 4B, maths) | Asked with a gap (52) | Asked with none (54) |
|---|---:|---:|
| Yes or no, "is a value missing?" | 50 | 40 |
| List every needed value with a quote | 39 | 32 |
| Try to solve it | 41 | 18 |
| Try to solve it, common knowledge allowed | 31 | 6 |
| **The same, plus published figures and a messy example, only on drafts that ask for an amount** | **23** | **2** |

Asking the model afterwards whether the draft already answers its question removed few needless questions, and none in the fourth version.

## Costs

- One more local call on drafts that ask for an amount. The whole edit then takes about 3 seconds, or 26 seconds the first time while the models load.
  Other drafts are not slower.
- With a 2B editor, two models are loaded. Together they used 7.4 GB on the 8 GB laptop.
- The amount check knows English only. Other languages behave as before.
