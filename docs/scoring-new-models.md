# Study 2: scoring a model on its release day

Date: 2026-12-30. The [rules](study-2-plan.md) were committed before the first result (commit `61efdc6`). The study was run once and nothing in it was changed.
This is the part that looks back. The part that looks forward has started and has no result yet.

**In short:** from price, size, kind and release date alone, our estimate misses the later score by **3.8 points** on average. Two simple rules miss by 7.6 and 5.7. But
the estimate **did not lead to better suggestions**, because the app is too careful with it.

## How good is the guess?

139 models from 18 makers, July 2025 to December 2026. Each was guessed only from models released at least 30 days before its month. Their scores run from 134 to 176.

| Guess | Average miss, in points | 95% interval |
|---|---:|---:|
| **Our estimate** | **3.8** | 3.0 to 4.3 |
| Previous model of the same family or maker | 5.7 | 4.7 to 7.0 |
| Average of the 10 nearest prices | 7.6 | 6.0 to 8.9 |
| Past-year average | 9.2 | 6.1 to 11.7 |

The stated 80% range held **80%** of the later scores (73% to 88%).

## The three main tests

| Test | Difference | 95% interval | Corrected p | What we may say |
|---|---:|---:|---:|---|
| Our estimate against the price group | −3.8 points | −4.9 to −2.5 | 0.0007 | **Better than simple rules** |
| Our estimate against the previous model | −1.9 points | −3.3 to −1.2 | 0.0007 | (needs both tests, and both pass) |
| Suggestions: the app's rule against waiting for a score | 0.0 points | 0.0 to 0.0 | 1 | **No difference at all** |

By the rule fixed in advance, "the range is honest" also holds.

## Why the suggestions did not improve

The app marks an estimate down by one standard error and caps it at the past-year median. A capped model never comes first when a scored model above the median is allowed.
In all 72 monthly picks, the app chose exactly what someone who waits would choose.

| Way to pick | Average loss, in points |
|---|---:|
| The app's rule, and waiting | 1.3 |
| Estimate without markdown or cap | 2.2 |
| Most expensive | 5.2 |
| Newest | 5.5 |

- **The caution is right, on this evidence.** Without it, picks were better 8 times and worse 19 times out of 72. The highest guess is often a lucky one.
- **Waiting costs little:** 1.3 points on average, and nothing in 40 of 72 picks.
- One group stands out: under $1, the estimate without caution lost 0.6 and the app 1.0. That was seen afterwards, in 18 picks, so it is an idea to test and not a reason to change the app.

The estimate is still useful where the app shows a score for a new model, and where someone can only use models without a score. This study did not test the second case.

## Where it goes wrong

These are exploratory numbers.

- **It guesses the strongest models too low.** For the 17 models that scored 165 or more, by 7.5 points on average. Claude Opus 5.6 was guessed at 164 and scored 176. Some of this is
  expected when only the best results are selected.
- **It got worse lately.** From October to December 2026 the average miss was 5.0 and the range held only 65% of scores.
- **Models with their size in the name are no better than the past-year average:** a miss of 5.0 against 4.7, with only 19 models.
- **Open or cheaply hosted large models are guessed too high**, such as Muse Spark Open (172 guessed, 155 scored).
- Makers with no earlier model: a miss of 3.9, with only 10 models.
- Prices of 31 October instead of today's changed little: 3.6 for the same 118 models either way.

## Limits

- **The method was designed in December 2026 with these scores in view.** The training models were always older, but its inputs were not chosen blind.
- Scores are today's version, and prices are from late 2026, not from each release day.
- Epoch scores well-known models. The estimate may do worse on the little-known ones that need it most.
- Six models have neither a price nor a size and could not be placed: Grok 4 Fast, Muse Spark, Tencent Hy4, GPT-Ada, and the previews of Mistral 5 Flash and Nano.
- One number for general ability does not say who is best at one person's task.
- Predicting later models from their release date is not new. See [earlier work](earlier-work-new-models.md) for what is, and for a comparison with date alone that was added
  afterwards: date alone misses by 5.6 points, and date with price by 3.4, about as well as our full estimate.

## Looking forward

The app writes down a dated guess for each new model. The first ten are in `fixtures/day-one-predictions-2026-12-30.jsonl`. They will be scored once 20 such models have a published score. One of them, Claude Mythos 5.2, will not be counted: its data came from a list that we [no longer read](decisions/0058-no-openrouter-list.md).
**This is the stronger evidence**, because nobody can tune a guess that is already saved. The app must run regularly to collect them.

## Repeat it

```bash
npx tsx training/towers/place-study-run.ts /mnt/d/router-data/watch/2026-12-30
```

The script refuses other input files than those named in the rules. Every guess and pick is in `fixtures/study-2-look-back.json`. A separate calculation in Python gave the same guess for all 139 models.
Scores: Epoch Capabilities Index, Epoch AI, CC BY 4.0. Facts: models.dev, MIT.
