# Study 2 plan: scoring a model on its release day

Written on 2026-12-30, **before any result of this study was computed**. It turns the outline in [the study plan](study-plan.md) into fixed rules. The rules and
the script are committed before the first run. Later changes are listed under [Changes](#changes). Results go in [scoring new models](scoring-new-models.md).

**Question.** On the day a model comes out, with only its price, size, kind and release date, how well can we guess the score it gets later? And does using
that guess lead to better suggestions than waiting for the score?

## Data

- Scores: [Epoch Capabilities Index](https://epoch.ai/benchmarks) (CC BY 4.0), downloaded 2026-12-30, SHA-256 `2776e8a9…52f5`.
- Facts: models.dev (MIT), downloaded 2026-12-30, SHA-256 `07979a77…035c`.
- Tested: every scored model released from 2025-07 to 2026-12 that has a price or a size. A model with neither can't be placed; those are counted and named.

## Looking back

For each release month, the estimate is fitted again on models released **at least 30 days before that month began**, because a score takes time to appear. The
method is the app's own (`fitIndexGuess`): the same inputs, the same start (June 2024), nothing tuned. Three simple rules get the same training models:

| Rule | Guess for a new model |
|---|---|
| **Price group** | Average of the 10 past-year models with the nearest output price. Without a price: the past-year average |
| **Previous model** | Score of the newest earlier model with the same name apart from numbers (Claude Opus 5.5 for 5.6). If none, the maker's newest. If none, the price group |
| Past-year average | One number for all (for reference) |

**Suggestions.** At the end of each month someone picks one model from all tested models of the past 12 months, under four limits on the output price: none, $15, $5 and $1 per
million tokens. A model counts as scored 30 days after its release. Loss is the later score of the best model minus that of the picked one, in index points.

| Way to pick | What it does |
|---|---|
| **The app's rule** | Published score, or the estimate marked down by one standard error and capped at the past-year median |
| **Wait** | Leaves out models without a score |
| Plain estimate, newest, most expensive | For reference |

## Measures and rules

- **Main error:** average distance between guess and later score, in index points.
- **Range:** guess ± 1.28 standard errors, which should hold 80% of later scores. The standard error comes from the training models only.
- Models of one maker are not independent. So makers are resampled together for the 95% intervals, and signs are flipped by maker for the p values. Suggestions use months in the same way.
- **Three main tests**, corrected together with Holm: our estimate against the price group, our estimate against the previous model, and the app's rule against waiting.

What we may say, fixed now:

| Claim | Needs |
|---|---|
| "Better than simple rules" | Corrected p under 0.05 against **both**, and an error at least 10% lower than both |
| "The range is honest" | It holds 70% to 90% of later scores |
| "Better not to wait" | Corrected p under 0.05, and a lower loss |

Anything else is reported as "no clear difference", or as worse if it is worse. All other numbers are exploratory: prices from the list of 31 October (for releases until then), makers with no earlier model,
models with and without a size in the name, and the error by quarter.

## Looking forward

`fixtures/day-one-predictions-2026-12-30.jsonl` holds the first ten guesses, SHA-256 `a6116bbade5b456a…5928d399`. The app adds a row for each new model (`docs/new-models.md`). The plain guess is worked out
again from the facts in each row and the weights in `router-value.v1.json`. It is scored with the same measures once 20 of these models have a published score. Until then only the count is reported.

## Known limits before we start

- **The method was designed with these scores in view.** Its inputs, markdown and cap were chosen on 22 to 24 December 2026. Fitting on the past only does not undo that. Only the forward part is free of it.
- **While counting models for this page, Claude saw their names in the order of the score file**, which runs from high to low. No guess or error had been computed.
- **Scores and prices are today's, not those of the release day.** Epoch refits old scores, and prices fall. The 31 October prices test a small part of this.
- Only models that Epoch chose to score are tested. Small and little-known models, which most need a guess, are rare among them.
- The score is one number for general ability. It says little about one person's task.

## Changes

- **2026-12-30, after the result:** release date alone was added as a comparison, because the literature search showed that it is the known baseline. It is exploratory and in its own
  script. The main tests and claims stay as they were. See [earlier work](earlier-work-new-models.md).
