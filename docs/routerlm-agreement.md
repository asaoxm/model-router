# RouterLM agreement pilot ("answer first, then choose")

Date: 2026-12-22. Builds on [the route-or-rewrite pilot](routerlm-route-or-rewrite.md) and the
[2026-11-30 local training study](routerlm-local-training-study.md).

## Question

Can we skip routing up front by letting the models answer first? Two ways to try:

- **Majority vote:** several models answer, and the most common answer wins.
- **Escalation:** call the cheapest models first and stop as soon as two of them agree.

**Go rule.** A policy passes if, on the 72 held-out prompts, it does either of these:

- beats fixed Qwen3.5 4B by at least 4 points;
- matches the 4B while running a 3.8B-or-larger model on fewer than half the prompts.

## Design

- **Data:** the same 216 prompts as the study, 144 train and 72 held-out.
- **Models:** the same eight Ollama builds, with every digest checked against the study.
- **Decode settings:** temperature 0, num_ctx 1024, num_predict 160, seed 20261129. Ollama 0.40.22.
- **One answer pass per model,** with `logprobs: true`. Each answer's final text and per-token logprobs are saved. Every policy below is replayed offline from these 1,728 answers, with no further model calls.
- **When answers agree:** two answers agree when they are equal in the form the task's scorer compares:
  - GSM8K: the numeric value;
  - BANKING77: the exact label;
  - SQuAD: the normalized span.

  Empty answers abstain.
- **Escalation order:** smallest first, by parameter count:

  granite4 0.35B → qwen3.5 0.8B → qwen3.5 2B → ministral 3B → phi4-mini 3.8B → qwen3.5 4B → mistral 7.2B → qwen2.5-coder 7.6B.

  If no two models agree, the last model in the chain answers.
- **Tie-breaks and selection:** ties and "top N" use the train-split ranking. Tunable policies are chosen on the 144 train prompts only, then reported on held-out. The tunable parts are:
  - which models go in the chain;
  - each model's confidence bar, set as the lowest mean token logprob at which its accepted train answers still reach a target precision.

  Each tunable family reports two picks, when they differ:
  - the most accurate on train;
  - the cheapest that still matches the 4B's train accuracy.
- **Consistency checks:**
  - Turning logprobs on changed nothing: all 1,728 scores equal the rewrite pilot's control run.
  - Against the 2026-11-30 study, 1,720 of 1,728 scores match, the same runtime drift as before.

## Results (72 held-out prompts)

"Big" counts prompts that ran any model of 3.8B or more (phi4-mini, qwen3.5 4B, or either 7B). The Δ, p and 95% interval columns compare each policy with fixed Qwen3.5 4B: McNemar exact p, and a 10,000-resample paired bootstrap interval in points.

| Policy | Correct | Δ vs 4B (pts) | p | 95% interval | Runs the 4B | Big | Calls/prompt |
|---|---:|---:|---:|---|---:|---:|---:|
| **Fixed Qwen3.5 4B** | **49** | — | — | — | 72 | 72 | 1 |
| Fixed Qwen3.5 2B | 43 | −8.3 | 0.15 | −18.1 to +1.4 | 0 | 0 | 1 |
| E5 router (study checkpoint) | 47 | −2.8 | 0.73 | −11.1 to +5.6 | 26 | 43 | 1 |
| Majority vote, all eight | 49 | 0 | 1.00 | −6.9 to +6.9 | 72 | 72 | 8 |
| Majority vote, top 5 on train | 48 | −1.4 | 1.00 | −6.9 to +4.2 | 72 | 72 | 5 |
| Majority vote, top 3 on train | 46 | −4.2 | 0.25 | −9.7 to 0 | 72 | 72 | 3 |
| Two agree, all eight, smallest first | 45 | −5.6 | 0.34 | −13.9 to +2.8 | 13 | 20 | 3.9 |
| Two agree, smallest first, stop at the 4B | 43 | −8.3 | 0.07 | −16.7 to −1.4 | 13 | 20 | 3.7 |
| Two agree, cheapest chain that matched the 4B on train (granite → 0.8B → 2B → ministral → coder 7B) | **48** | −1.4 | 1.00 | −11.1 to +8.3 | **0** | **20** | 3.5 |
| Two agree, most accurate chain on train (0.8B → 2B → mistral → coder) | 45 | −5.6 | 0.34 | −13.9 to +2.8 | 0 | 33 | 2.8 |
| Confident only, 80% bar (cheapest that matched the 4B on train) | 46 | −4.2 | 0.45 | −11.1 to +2.8 | 24 | 24 | 3.6 |
| Confident only, 85% bar (most accurate on train) | 45 | −5.6 | 0.13 | −11.1 to −1.4 | 28 | 28 | 3.9 |
| Confident or two agree, 85% bar | 41 | −11.1 | 0.02 | −19.4 to −2.8 | 13 | 17 | 3.3 |
| Oracle (any model right) | 59 | | | | | | |

**No policy passes the go rule.** None beats the 4B. The closest candidate:

- **Policy:** two agree over granite → 0.8B → 2B → ministral → coder 7B.
- **Result:** 48 of 72 against the 4B's 49. That misses "matches" by one prompt.
- **Cost:** it runs a big model on only 20 of 72 prompts, and never the 4B.
- **Uncertainty:** its interval, −11.1 to +8.3 points, sits either side of zero.

## How much is noise

- **Sample size:** one prompt is 1.4 points on 72 prompts.
- **Interval width:** the paired intervals run about 15 to 20 points wide. A real difference of ±8 points could hide in any of them.
- **Significance:** McNemar needs roughly a 6–0 split of disagreeing prompts before p drops below 0.05.
- **What this rules in and out:**
  - The 4-point bar is about 3 prompts, so even a pass would not have been significant on its own.
  - The data does rule out a large win: no interval for a cheap policy reaches +10 points.
  - Two policies are clearly worse than the 4B: "two agree, stop at the 4B" and "confident or two agree". Their intervals exclude zero.

## Why agreement does not help much here

- **The panel is lopsided.** Qwen3.5 4B is the only strong model on these tasks: 83 of 144 on train. The 2B and 0.8B are next, at 82 and 76. The other five score 28–63 of 144.
- **The small Qwens fail together.** They share a family, so their errors are correlated. When they agree, they are often wrong together.
- **Early agreement is right only part of the time.** In smallest-first order, the first agreement was correct:
  - 13 of 16 times when it came at the 0.8B;
  - 19 of 25 at the 2B;
  - 6 of 11 at ministral;
  - 1 of 7 at phi4-mini.
- **The vote ties the 4B for a reason.** All-eight voting reaches 49 only because ties go to the 4B, at eight calls per prompt.
- **Confidence carries little signal.** Mean token logprob barely separates right from wrong at these sizes. Thresholds tuned on train lost 3 to 8 prompts on held-out.

## Cost

- **GPU time:** about 13 minutes for one answer pass over all eight models, 1,728 answers in total.
- **Warm compute per prompt** (the sum of the called models' `total_duration − load_duration`, run one after another):

  | Policy | Seconds per prompt |
  |---|---:|
  | Fixed 4B | 0.30 |
  | Cheapest two-agree chain | 0.53 |
  | Vote, all eight | 1.77 |

- **On a single GPU, saving the 4B costs more time.** Escalation saves calls to the 4B but runs several models one after another.

## Files

- **Script:** `training/towers/agreement.ts`, with two modes: `answer`, which resumes and writes one shard per model, and `compare`, which runs offline.
- **Shared router code:** the study router and score loaders moved to `training/towers/study-router.ts`. `route-or-rewrite.ts` now imports them, and its report is byte-for-byte unchanged.
- **Raw data** (git-ignored), in `training/data/exports/routerlm-agreement/`:
  - `answers-0..7.json` (text, score, timings, logprobs);
  - `identity.json`;
  - `report.json` (every policy on held-out and train, both comparisons, and agreement precision).

## Replay

```bash
OLLAMA_MODELS=/mnt/d/ollama-models OLLAMA_HOST=127.0.0.1:11435 ollama serve
OLLAMA_ORIGIN=http://127.0.0.1:11435 OLLAMA_MODELS=/mnt/d/ollama-models pnpm exec tsx training/towers/agreement.ts answer
pnpm exec tsx training/towers/agreement.ts compare
```
