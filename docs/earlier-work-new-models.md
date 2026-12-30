# Earlier work: scoring and suggesting brand-new models

Date: 2026-12-30. Background for [Study 2](scoring-new-models.md). Eleven web searches, and the closest pages read. **This is a careful look, not a full literature review.**

**In short:** predicting a later model's score from its release date is **not new**, and neither is routing to models that a router never saw. We did not find a study that guesses **one
named model's** general score from its **public listing** (price, size, date, kind), tests that on later models, and then checks whether the guess **beats waiting for a score**. That is the
part we can offer, worded as "we found no earlier study", not "we are the first".

## Closest work

| Paper | What it did | How ours differs |
|---|---|---|
| [Forecasting Frontier Language Model Agent Capabilities](https://arxiv.org/abs/2502.15850) (2025) | Predicts benchmark scores of later models from release date or training compute, tested on later dates with 38 models. Aims at the frontier | No price. Not used to choose a model |
| [Shift, Stretch, Predict](https://neurips.cc/virtual/2026/183160) (NeurIPS 2026, evaluation competition) | For models not seen in training, uses the **release date** to estimate their ability | Only the abstract could be read. It names no price or size, and gives no numbers |
| [How predictable is language model benchmark performance?](https://arxiv.org/abs/2401.04757) (2024) | Predicts scores from size and training data. Off by about 6 points for one group of tests, 18 for single tasks | Needs training facts that most makers no longer publish |
| [A Rosetta Stone for AI Benchmarks](https://arxiv.org/abs/2512.00193) (2025) | The method behind the score we predict. Extends the frontier trend | Epoch says it uses no date, maker or compute for a model's score, so our inputs don't leak into the target that way |
| [The Price of Progress](https://arxiv.org/abs/2511.23455) (2025) | Explains the **cost** of a test run from the score and the date | The other direction, and nothing is predicted for new models |

## Routing to models never seen before

| Paper | What it needs from the new model |
|---|---|
| [UniRoute](https://arxiv.org/abs/2502.08773) (2025) | Its answers on a set of test prompts |
| [ZeroRouter](https://arxiv.org/abs/2601.06220) (2026) | Its answers on about 200 chosen prompts. Tested on 50 models released later |
| [Model-SAT](https://arxiv.org/abs/2502.17282) (2025) | A test of 50 tasks |
| [RouteFM](https://arxiv.org/abs/2609.37362) (2026) | As few as 8 measured answers |
| [ParetoBandit](https://arxiv.org/abs/2604.00136) (2026) | A short trial on real traffic, after a rough starting guess |
| [RLCascadeRouter](https://arxiv.org/abs/2608.15817) (2026) | **Only a text description.** After three models were swapped, its average fell from 59.3 to 54.0; training again gave 60.6 |
| [JEPA-LLM-Router](https://github.com/Atharva-insane/JEPA-LLM-Router) (code, no paper found) | A mode with **no measured answers**, tested mostly on made-up data |

So a router that needs no measured answers exists too. Most need a few. None of the pages we read compared using a new model at once with waiting until it is measured.

## What this changed in our study

The search showed that **release date alone** is the baseline to beat, and our fixed rules had left it out. We added it afterwards (`place-study-extra.ts`), so these numbers are
exploratory. Same 139 models:

| Guess from | Average miss | Our estimate against it |
|---|---:|---|
| Price only | 12.7 | Better |
| Release date only | 5.6 | Better by 1.8 points (1.0 to 2.9) |
| Everything but price | 4.8 | Better by 1.1 points (0.6 to 1.5) |
| **Our estimate** (date, price, size, reasoning) | 3.8 | |
| Date and price | 3.4 | No clear difference (p 0.19) |

- **Price adds real information on top of the date.** This is our most useful finding for the report.
- **Size and the reasoning flag add nothing we can measure.** A simpler estimate would do as well. The app is unchanged: choosing it now, after seeing these scores, would be tuning on the
  test. The forward part can compare both on new models.

## What we may and may not claim

- **May:** public price and release date place a new model within about 4 points on this scale, better than the date alone, and this gave no better suggestions than waiting for the score.
- **May:** we found no earlier study of that last question.
- **May not:** that we are the first to predict scores of new models, or the first to route to unseen ones.

## What we could not read

- *Shift, Stretch, Predict*: the full paper was behind a browser check. **Read it by hand before the report is final**, because it is the closest one.
- [Targeting the Exceptions](https://aclanthology.org/2026.findings-emnlp.2428/) (EMNLP Findings 2026) and [Agent-as-a-Router](https://arxiv.org/abs/2606.22902) (2026): only the abstracts, which do not say how a new model is treated.
- Long papers were read in part, with the rest from an automatic summary. Check each number at the source before quoting it.

```bash
npx tsx training/towers/place-study-extra.ts /mnt/d/router-data/watch/2026-12-30
```
