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

## Follow-up: 528 new held-out prompts

The 72-prompt result could not separate the policies, so the same frozen policies were scored again on a new, larger held-out set. Nothing was re-tuned: every train-selected choice still comes from the 144 study train prompts.

### The test set

- **Size:** 528 prompts, 176 from each source.
- **Where they come from:** the same publisher held-out splits the study's development prompts used (GSM8K test, BANKING77 test, SQuAD v1.1 validation). They were read from the study's pinned, checksummed source cache, so nothing was downloaded.
- **What is excluded:**
  - every row the study already used;
  - every near-duplicate cluster of a study or earlier public-set prompt;
  - every family (BANKING77 intent or SQuAD article) the study's train split or the earlier public set used.
- **Family cap:** at most 6 prompts per family. That is the study's train cap; 4, its held-out cap, left too few BANKING77 intents. The set covers 35 intents and 47 SQuAD articles.
- **Freezing:** seed 20261222. `dataset.json` records the dataset checksum together with the study's and the public set's checksums.
- **Router inputs:** the E5 router needs embeddings of the new prompts. They come from the pinned encoder (`pilot-encode.py`, ONNX Runtime 1.23.2, tokenizers 0.22.2). As a check, the same encoder re-embedded the 216 study prompts and reproduced the saved embeddings exactly (largest difference 0).

### Results (528 test prompts)

Δ, p and the 95% interval compare each policy with fixed Qwen3.5 4B, as above. "Params/prompt" is the summed parameter count, in billions, of the models a policy runs.

| Policy | Correct | Δ vs 4B (pts) | p | 95% interval | Runs the 4B | Big | Params/prompt (B) |
|---|---:|---:|---:|---|---:|---:|---:|
| **Fixed Qwen3.5 4B** | **328** (62.1%) | — | — | — | 528 | 528 | 4.0 |
| Fixed Qwen3.5 2B | 302 | −4.9 | 0.002 | −8.0 to −1.9 | 0 | 0 | 2.0 |
| E5 router (study checkpoint) | 319 | −1.7 | 0.27 | −4.4 to +0.9 | 185 | 345 | 4.2 |
| Majority vote, all eight | 322 | −1.1 | 0.44 | −3.6 to +1.3 | 528 | 528 | 28.8 |
| Majority vote, top 5 on train | **337** | **+1.7** | 0.11 | −0.2 to +3.6 | 528 | 528 | 17.4 |
| Majority vote, top 3 on train | 331 | +0.6 | 0.66 | −1.1 to +2.3 | 528 | 528 | 6.8 |
| Two agree, all eight, smallest first | 322 | −1.1 | 0.54 | −4.2 to +1.9 | 108 | 148 | 7.6 |
| Two agree, smallest first, stop at the 4B | 320 | −1.5 | 0.34 | −4.2 to +1.1 | **108** | **148** | 5.7 |
| Two agree, cheapest chain that matched the 4B on train | 318 | −1.9 | 0.33 | −5.3 to +1.5 | 0 | 148 | 5.9 |
| Two agree, most accurate chain on train | 303 | −4.7 | 0.01 | −8.1 to −1.1 | 0 | 230 | 8.8 |
| Confident only, 85% bar | 319 | −1.7 | 0.18 | −4.0 to +0.4 | 207 | 207 | 7.0 |
| Confident only, 80% bar | 312 | −3.0 | 0.03 | −5.5 to −0.6 | 175 | 175 | 6.0 |
| Confident or two agree, 85% bar | 306 | −4.2 | 0.005 | −7.0 to −1.3 | 94 | 116 | 4.7 |
| Oracle (any model right) | 396 | | | | | | |

**No policy passes the go rule on the test set either.**

- **Nothing beats the 4B by 4 points.** The best is the top-five vote at +1.7 points. Its interval runs from −0.2 to +3.6, so a 4-point gain is ruled out. It also runs five models, about 17B parameters per prompt.
- **Nothing matches the 4B with big models on fewer than half the prompts.** The closest is two agree, smallest first, stopping at the 4B:
  - it runs the 4B on 20% of prompts, and a 3.8B-or-larger model on 28%;
  - it scores 320 against 328, which is −1.5 points (interval −4.2 to +1.1).

  That is close, but it falls short of "matches". It also runs about 5.7B parameters per prompt against the 4B's 4.0, because the small models it calls first add up.
- **The router does not beat the fixed 4B.** It scores 319, −1.7 points (p = 0.27), and runs a big model on 65% of prompts.
- **The 72-prompt ranking held up.** The policies that were clearly worse there are clearly worse here too:
  - the most accurate two-agree chain;
  - "confident or two agree";
  - the 80% confidence bar.
- **What the extra prompts did:** about seven times as many prompts cut the interval width from roughly 18 points to roughly 5. A one-prompt gap is now about 0.2 points.

**Cost against accuracy.** Only fixed single models and two of the votes lie on the frontier, meaning no other policy is both cheaper and more accurate. Ordered by cost:

| Policy | Params/prompt (B) | Correct of 528 |
|---|---:|---:|
| Granite 350M | 0.35 | 125 |
| Qwen 0.8B | 0.8 | 271 |
| Qwen 2B | 2.0 | 302 |
| Qwen 4B | 4.0 | 328 |
| Top-3 vote | 6.8 | 331 |
| Top-5 vote | 17.4 | 337 |

Every escalation and confidence policy sits below that line, so with this set of models a cheaper single model always beats an escalation policy of the same cost.

**Where the policies differ, by source.** Each cell is correct answers of 176, then the difference from fixed Qwen3.5 4B in points.

| Policy | GSM8K | BANKING77 | SQuAD |
|---|---|---|---|
| Fixed 4B | 24 | 165 | 139 |
| Top-5 vote | 23 (−0.6) | 167 (+1.1) | 147 (+4.5) |
| Two agree, stop at 4B | 16 (−4.5) | 158 (−4.0) | 146 (+4.0) |
| E5 router | 25 (+0.6) | 161 (−2.3) | 133 (−3.4) |

- **SQuAD:** agreement helps on span extraction, about +4 points.
- **GSM8K and BANKING77:** it hurts on maths and intent labels, because the small Qwens agree on the same wrong number or letter.
- **GSM8K is hard for every model at these settings:** the 4B gets 24 of 176. The 160-token cap and the "just the number" instruction leave little room to work the problem.
- **Early agreement:** when the first agreement came at the 0.8B, it was right 102 of 125 times (82%). At the 2B it was right 158 of 211 times (75%).

## Maths re-run: room to work the problem

The GSM8K scores above were very low (the 4B got 24 of 176) because the prompt asked for only the final number. This run repeats every GSM8K prompt, 72 from the study and 176 from the test set, in two arms:

- **Control:** the original prompt and settings, run again. All 1,984 replies were identical, text included, so runtime drift plays no part.
- **Work:** the prompt asks for step-by-step working and a final `Answer: <number>` line, with `num_ctx` 2048 and `num_predict` 1024. The number on the last `Answer:` line is scored, or the last number in the reply if there is no such line.

The work arm changes the instruction, the token budget and the extraction together. Extraction explains little: applied to the old replies, it moves the 4B only from 24 to 26. The instruction and the budget were not separated.

### Single models on the 176 maths test prompts

| Model | Number only | With working | Cut off at 1,024 tokens and wrong |
|---|---:|---:|---:|
| Granite 350M | 4 | 52 | 1 |
| Qwen3.5 0.8B | 3 | 87 | 16 |
| Qwen3.5 2B | 9 | 128 | 14 |
| Ministral 3B | 2 | 155 | 7 |
| Phi4-mini 3.8B | 10 | 156 | 0 |
| **Qwen3.5 4B** | **24** | **162** | 6 |
| Mistral 7B | 6 | 97 | 0 |
| Qwen2.5-coder 7B | 31 | 146 | 0 |
| Oracle | 57 | 170 | |

### Policies with the new maths answers

The banking and SQuAD answers are unchanged. Chains, vote members and confidence bars were chosen again on the 144 train prompts, using the new maths answers, so some differ from the ones above. Δ compares with fixed Qwen3.5 4B.

| Policy | Maths (of 176) | Maths Δ, 95% interval | All (of 528) | All Δ, 95% interval | Big (of 528) | Seconds/prompt |
|---|---:|---|---:|---|---:|---:|
| **Fixed Qwen3.5 4B** | **162** | — | **466** | — | 528 | 3.13 |
| Vote, all eight | 159 | −1.7 (−5.1 to +1.7) | 462 | −0.8 (−3.2 to +1.7) | 528 | 21.89 |
| Vote, top 3 on train | 161 | −0.6 (−2.8 to +1.1) | 472 | +1.1 (−0.2 to +2.5) | 528 | 8.67 |
| Vote, top 5 on train | 158 | −2.3 (−5.7 to +0.6) | 472 | +1.1 (−0.8 to +3.2) | 528 | 14.61 |
| Two agree, all eight, smallest first | 150 | −6.8 (−11.9 to −1.7) | 454 | −2.3 (−5.3 to +0.6) | 59 | 6.19 |
| Two agree, smallest first, stop at the 4B | 151 | −6.3 (−11.4 to −1.7) | 455 | −2.1 (−4.9 to +0.8) | 59 | 5.74 |
| **Two agree, most accurate on train** (0.8B → 2B → ministral → 4B → coder) | 156 | −3.4 (−8.0 to +0.6) | **467** | +0.2 (−2.5 to +2.8) | **71** | 6.44 |
| Two agree, cheapest at the 4B's train accuracy (0.8B → 2B → ministral) | 151 | −6.3 (−11.4 to −1.1) | 452 | −2.7 (−5.7 to +0.4) | 0 | 5.35 |
| Confident only, 95% bar | 161 | −0.6 (−2.8 to +1.1) | 457 | −1.7 (−3.2 to −0.2) | 256 | 10.01 |
| Confident only, 90% bar | 152 | −5.7 (−9.7 to −1.7) | 448 | −3.4 (−5.7 to −1.1) | 103 | 6.19 |
| Confident or two agree, 95% bar | 150 | −6.8 (−11.9 to −2.3) | 448 | −3.4 (−6.4 to −0.4) | 50 | 5.65 |
| E5 router (old training labels) | 147 | −8.5 (−13.6 to −4.0) | 441 | −4.7 (−7.4 to −2.1) | 345 | 4.04 |
| Oracle | 170 | | 509 | | | |

- **Neither voting nor the cascades win on maths.** No policy beats the 4B's 162. The votes are within noise of it, and most cascades are clearly worse.
- **One policy passes the go rule over all 528 prompts, by one prompt.** The train-chosen two-agree chain scores 467 against 466 and runs a 3.8B-or-larger model on 71 prompts (13%). Treat this as a lead, not a win:
  - its interval allows a loss of up to 2.5 points;
  - it is one of several policies tested, on a set already used once;
  - on the original 72 held-out prompts it scores 61 against 63, so over all 600 it is one prompt behind (528 against 529);
  - it saves calls to big models, not work: 6.44 s per prompt against 3.13 s, and 4.6B parameters run against 4.0B.
- **The router result is not a fair test of routing.** Its head was trained on the number-only outcomes, where maths looked almost hopeless for every model. It needs retraining on the new answers.
- **There is less left to win on maths.** The oracle is 8 prompts above the 4B on maths. Over all 528 the gap is 43 prompts (8.1 points), down from 68 (12.9 points).

GPU time for both arms was about 5.1 hours: 27 minutes for the control and 4.7 hours for the work arm.

## Cost

- **GPU time:**
  - study prompts: about 13 minutes for one answer pass over all eight models, 1,728 answers in total;
  - test set: about 40 minutes for 4,224 answers.
- **Warm compute per prompt** (the sum of the called models' `total_duration − load_duration`, run one after another):

  | Policy | Seconds per prompt |
  |---|---:|
  | Fixed 4B | 0.30 |
  | Cheapest two-agree chain | 0.53 |
  | Vote, all eight | 1.77 |

- **On a single GPU, saving the 4B costs more time.** Escalation saves calls to the 4B but runs several models one after another.

## Files

- **Test set:** `training/towers/test-set-data.ts` freezes it. The frozen set and its embeddings are in `training/data/exports/routerlm-test-set/` (`dataset.json`, `embeddings.json`), which git ignores.
- **Test-set answers:** in `training/data/exports/routerlm-agreement/test/`, which git ignores.
- **Maths re-run answers:** `maths-control/` and `maths-work/`, in both `training/data/exports/routerlm-agreement/` and its `test/` folder. The reports are `report-maths-control.json` and `report-maths-work.json`.
- **Script:** `training/towers/agreement.ts`, with four modes:
  - `freeze`, which builds the test set;
  - `embedding-input`, which writes the encoder input for the test set;
  - `answer [study|test] [control|work]`, which resumes and writes one shard per model; the optional arm runs only the maths prompts;
  - `compare [control|work]`, which runs offline; the optional arm swaps in that arm's maths answers.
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

To rebuild the test set and answer it, use a Python 3.11+ environment with the pinned ONNX Runtime and tokenizers wheels:

```bash
pnpm exec tsx training/towers/agreement.ts freeze
pnpm exec tsx training/towers/agreement.ts embedding-input | python3 -B training/towers/pilot-encode.py training/data/exports/routerlm-pilot/e5 > training/data/exports/routerlm-test-set/embeddings.json
OLLAMA_ORIGIN=http://127.0.0.1:11435 OLLAMA_MODELS=/mnt/d/ollama-models pnpm exec tsx training/towers/agreement.ts answer test
```

To repeat the maths re-run, with the same two environment variables set:

```bash
pnpm exec tsx training/towers/agreement.ts answer study work
pnpm exec tsx training/towers/agreement.ts answer test work
pnpm exec tsx training/towers/agreement.ts compare work
```
