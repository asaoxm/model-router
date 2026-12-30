# Value routing: choosing among local and cloud models, including new ones

Smart static routing (`router/smart`) now predicts, for each model it could use, the chance of a
right answer and the cost. It picks the model with the best expected value. A model does not have
to be in any training data. The decision record is [0045](decisions/0045-smart-ranks-by-value.md).

No paid model was called for this work. All cloud results come from public datasets.

## How a pick is made

Which price stands for a model, how copies are joined and how the three picks are chosen is in
[decision 0053](decisions/0053-three-picks-and-honest-prices.md).

1. **Ability.** Each model gets one number on the Epoch Capabilities Index scale.
   - If the index lists the model, that published number is used. This covers 292 releases, up to Claude Opus 5.6 (2026-12-21).
   - Otherwise it is estimated from the price, size, release date and whether it is a reasoning
     model. On makers the estimate was not fitted on, it is off by about 4.5 index points.
   - Estimates are marked down by one standard error and capped at the median of last year's scored releases.
2. **Prompt.** The text gives a difficulty and an expected answer length, once for reasoning models
   and once for the others. These weights come from 31 models answering 2,432 public prompts, and
   from 848 easier or shorter ones (see [Short prompts](#short-prompts-updated-2026-12-24)).
3. **Value.** Chance × what a right answer is worth − cost. A free local model has no token cost.
4. **Special models.** Speech, image, embedding, safety and similar models are recognised by name and rank after
   general ones.
5. **Margin.** The model that is usually best keeps the job unless another gains at least 5 points on this prompt.

The policy's existing `utility` setting says what a right answer is worth:

| `utility` | A right answer is worth |
|---|---:|
| `cheapest` | $0.01 |
| `balanced` (default) | $0.10 |
| `quality` | $1.00 |

**Coding agents are priced differently.** When a request carries tools that run commands or change files, Smart estimates
the whole task: about 3.7 million input tokens, mostly cached, and a chance of finishing that depends on ability alone. A
finished task is worth $1, $5 or $20. See decision [0048](decisions/0048-agent-task-estimates.md).

The same gates as before run first. Your Compare top 3 picks and the gateway's own error and speed
measurements still move the ranking. If the artifact is missing, Smart uses its older catalog rules.

## Outside check: models and prompts it never saw

`value-outside.ts` runs the gateway's own ranking code. "Net" is quality minus cost, in points,
against the best single model that could only be known afterwards. Ranges are 95% intervals.

**Eight local Ollama models, 528 prompts.** None of the eight was in the training panel.

| Choice | Correct |
|---|---:|
| Best single model, known afterwards (Qwen3.5 4B) | 466 |
| Smart with value predictions | 466 |
| Smart before | 421 |

Smart chose Qwen3.5 4B for every prompt, from its name alone. The predicted order of the eight
models agrees with their real order (rank correlation 0.97).

**Twenty cloud models of 2025–26, 203 open questions** (AutoBench, judge scores rescaled to 0–100).

| Setting | Choice | Quality | $ per 1,000 | Net |
|---|---|---:|---:|---:|
| `quality` | Best single model, known afterwards | 94.0 | 3.09 | 0 |
| | Smart with value predictions | 94.0 | 3.09 | 0.0 |
| | Smart before | 94.1 | 27.09 | −2.3 (−3.7 to −0.9) |
| `balanced` | Best single model, known afterwards | 92.4 | 0.70 | 0 |
| | Smart with value predictions | 90.9 | 0.34 | −1.1 (−2.6 to 0.2) |
| | Smart before | 94.1 | 27.09 | −24.7 (−34.6 to −15.6) |
| `cheapest` | Best single model, known afterwards | 90.9 | 0.34 | 0 |
| | Smart with value predictions | 90.8 | 0.34 | −0.1 (−0.3 to 0.0) |
| | Smart before | 94.1 | 27.09 | −264 (−368 to −171) |

Before the short prompts were added, `cheapest` scored −8.4: it chose Nemotron 3.5 Lightning, which
writes longer answers than predicted. The other rows did not change.

## Live check on free quotas (2026-12-23)

This section describes the router **before** the short prompts below were added.

`value-live.ts` asked real cloud models 60 prompts from the local test set: 20 maths, 20 intent
labels and 20 short extractions. Predictions were saved first. The eight local models' answers to
the same prompts were already stored. Four cloud models finished.

| Model | Predicted right | Really right | Predicted $ per 1,000 | Real $ per 1,000 |
|---|---:|---:|---:|---:|
| Qwen3.8 27B (Groq) | 85% | 97% | 20.50 | 0.64 |
| Gemini 3.5 Flash Lite | 79% | 90% | 12.78 | 0.26 |
| GPT-OSS 120B (Groq) | 72% | 92% | 3.67 | 0.17 |
| GPT-OSS 20B (Groq) | 64% | 93% | 1.86 | 0.10 |
| Qwen3.5 4B (local) | 52% | 92% | 0 | 0 |

Smart then chose among these four and the eight local models:

| Setting | Smart now | Right | Smart before | Best single, known afterwards | Net, now | Net, before |
|---|---|---:|---:|---|---:|---:|
| `cheapest` | local Qwen3.5 4B | 55 | 56 | GPT-OSS 20B, 56 | −0.6 (−5.8 to 4.5) | −1.8 (−2.5 to −1.1) |
| `balanced` | GPT-OSS 120B | 55 | 56 | Qwen3.8 27B, 58 | −4.5 (−11.2 to 0.5) | −3.0 (−8.0 to 0.4) |
| `quality` | Qwen3.8 27B | 58 | 56 | Qwen3.8 27B, 58 | 0.0 | −3.3 (−8.3 to 0.0) |

- **The order is right.** Predicted and real order agree across the 12 models (rank correlation 0.94).
- **The numbers are not.** On short, easy prompts the chances are too low and the costs 18 to 50 times
  too high, because the training prompts are hard and invite long answers. At `balanced` this made
  Qwen3.8 27B look too expensive. Read the shown chance and cost as a ranking, not a forecast.
- With 60 prompts, no setting shows a clear difference between the old and new Smart.
- Left out: Gemini 3.6 Flash (free quota used up after 10 prompts) and Gemma 4 26B on Workers AI
  (long thinking passed the gateway's 30-second limit; 4 prompts answered). From the full pool Smart had
  chosen Gemma for `cheapest` and `balanced`, and Gemini 3.6 Flash for `quality`, so those picks are untested.
- Smart's picks in the table were made again from the 12 finished models, with nothing retuned.
- Replies used about $0.10 at list prices. The Cloudflare dashboard showed 126 Workers AI
  neurons used on Gemma, timed-out attempts included as far as Cloudflare counted them.

### The two unfinished models (2026-12-24)

Longer last attempts (decision 0047) let Gemma finish its long answers. Both models then stopped at a free
limit, so this compares only the 25 prompts that all six answered:

| Model | Right of 25 | Mean output tokens | Real $ per 1,000 |
|---|---:|---:|---:|
| Qwen3.8 27B (Groq) | 24 | 152 | 0.72 |
| Gemini 3.6 Flash | 23 | 461 | 1.82 |
| GPT-OSS 120B (Groq) | 23 | 166 | 0.18 |
| GPT-OSS 20B (Groq) | 23 | 256 | 0.12 |
| Gemini 3.5 Flash Lite | 21 | 96 | 0.28 |
| Gemma 4 26B (Workers AI) | 19 | 958 | 0.30 |

Smart often puts Gemma first when Workers AI is connected, and here it had the fewest right answers. With 25 prompts
this is a warning sign, not proof, and nothing was retuned on it.

## Short prompts (updated 2026-12-24)

The live check showed costs 18 to 50 times too high on short prompts. The panel's prompts are hard and
invite long answers, so the router had never seen a one-word reply. It now also trains on:

| Source | Prompts | Answered by |
|---|---:|---|
| 11 easier LLMRouterBench benchmarks, 40 prompts each | 440 | 19 small open models |
| The local study's own training prompts | 288 | 8 local models |
| Authored and study prompts, on free quotas | 120 | 4 current cloud models |

None of the live check's 60 prompts, or the 528-prompt test set they come from, is used. They do share
three kinds of task with the study prompts, so the fair test hides that kind from all training.

**Cloud models, averages on the live check's prompts:**

| Prompt | Really right | Predicted: before | kind hidden | now | Real tokens | Predicted: before | kind hidden | now |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Maths | 100% | 78% | 83% | 84% | 314 | 5,719 | 2,459 | 995 |
| Intent label | 99% | 75% | 78% | 85% | 34 | 4,759 | 700 | 47 |
| Short extraction | 80% | 71% | 78% | 74% | 86 | 4,791 | 1,897 | 566 |

**Smart's choice among four cloud and eight local models, net points against the best single model:**

| Setting | Before | Kind hidden | Now |
|---|---:|---:|---:|
| `cheapest` | −0.6 | +0.6 | +0.8 |
| `balanced` | −4.5 | +0.4 | +0.2 |
| `quality` | 0.0 | 0.0 | 0.0 |

- **Estimates are better on every kind of prompt, seen or not.** They are still too high on length: about
  1.4 to 7 times for cloud models, and 8 to 22 times on a kind of task it never trained on. Before: 18 to 140.
- **Better picks at `balanced` now hold for a hidden kind of task too:** 58 right instead of 55. With only 40
  of the 120 cloud prompts they did not. Sixty test prompts are still few.
- **Hard prompts:** chance estimates are as good as before. The length error for models without reasoning
  rose slightly (0.45 to 0.51 in log units; 0.67 to 0.68 with reasoning, measured with 40 cloud prompts).

## Panel test: every model hidden

`unseen-eval.ts` uses 19 small open models (treated as free local models) and 12 cloud models on
2,432 prompts: maths, science, general knowledge and code. Each half of the prompts is scored by a
router trained on the other half. For the "never seen" rows, all models from the same maker are
removed first. Net is in points against the best single model, which needs every model's scores.

| A right answer is worth | Never seen, published index only | All models known |
|---:|---:|---:|
| $0.003 | +1.3 (0.1 to 2.4) | 0.0 |
| $0.01 | +3.0 (1.6 to 4.4) | +2.0 (0.8 to 3.1) |
| $0.03 | +3.9 (2.3 to 5.3) | +2.6 (1.7 to 3.5) |
| $0.10 | +0.9 (0.1 to 1.7) | +0.6 (−0.4 to 1.6) |
| $0.30 | −2.3 (−3.8 to −0.8) | +0.9 (0.2 to 1.7) |
| $1.00 | −6.2 (−7.7 to −4.7) | +0.1 (0.0 to 0.3) |

- **Mixing free local and paid cloud models is where routing by prompt pays.** With cloud models
  only, it never clearly beat the best single model using the index alone.
- **For the most expensive work the index alone is not enough.** At $1, adding 48 test answers per
  model cut the loss from 6.2 to 0.7 points.
- **Fewer test answers can hurt.** Twelve answers were too noisy above $0.03.
- Adding the E5 encoder to the text features improved the fit only slightly (log loss 0.598 against
  0.606), so the gateway does not need an encoder.

## Limits

- **Agent costs are rough.** Token use differs between models in ways nothing listed about them predicts, so a task can
  cost about seven times more or less than estimated. On held-out issues the agent estimate helped `quality` and
  `cheapest` but made `balanced` worse on one of three sets (decision [0048](decisions/0048-agent-task-estimates.md)).
- The training prompts are benchmark questions. Chat, writing and long documents are less certain,
  and a "right answer" is a loose idea there.
- Few models anchor the index to real results: 13 in the panel, of which only four are small.
- The markdown and cap on estimates were added after a first look at the AutoBench results, so that
  check is not fully blind. Neither was tuned to it. Likewise, the rule for models of unknown age was
  added after two of the eight local models could not be placed; it does not affect which one wins.
- The Epoch index is itself built partly from GPQA, one of the five panel benchmarks.
- 49 of the 252 AutoBench questions are left out because a score or cost is missing for at least one model.
- Release months and reasoning flags of the 19 small panel models were entered by hand and not
  checked against each model card.
- Models with neither a price, a size nor a published score are ranked last.
- The preview of providers you have not connected can still show doubtful prices: near-zero ones, and
  $0 offers for a model that has no paid offer under the same id to compare with.
- Only four live cloud models have been tested, on 60 short prompts, and no paid key was used.

## Data

Kept outside the repository, under `/mnt/d/router-data`:

| Source | License | Used for | SHA-256 |
|---|---|---|---|
| [LLMRouterBench](https://huggingface.co/datasets/NPULH/LLMRouterBench), rev `b95870f` | MIT | Training panel | `b79f8cde…c8f1` |
| [Epoch Capabilities Index](https://epoch.ai/benchmarks), downloaded 2026-12-24 | CC BY 4.0 | Ability | `40791e3c…5911` |
| [AutoBench router benchmark](https://huggingface.co/datasets/AutoBench/router-benchmark-2026-10), rev `fd62968` | CC BY 4.0 | Outside check only | matches its `SHA256SUMS` |
| Models.dev, already in `catalog/research/raw` | MIT | Prices and release dates | |

The shipped artifact, `catalog/research/router-value.v1.json` (221 KB), holds weights and the index
table. It contains no prompts or answers.

## Rebuild

```bash
npx tsx training/towers/cloud-panel-data.ts /mnt/d/router-data/llmrouterbench/data/bench-release
npx tsx training/towers/unseen-eval.ts lexical
npx tsx training/towers/short-prompts.ts /mnt/d/router-data/llmrouterbench/data/bench-release
npx tsx training/towers/value-train.ts /mnt/d/router-data/epoch-2026-12-24/data
npx tsx training/towers/value-short.ts
npx tsx training/towers/value-outside.ts /mnt/d/router-data/autobench-2026-10
```

To pick up new published scores, download Epoch's `benchmark_data.zip` again, unpack it and run
`value-train.ts`. New catalog models need only `npm run catalog:sync`, which now keeps release dates.
