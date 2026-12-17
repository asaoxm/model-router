# RouterLM public development comparison

The next local experiment tests whether the frozen eight-model checkpoint generalizes beyond the authored pilot. The release plan still needs at least 20,000 eligible scored training prompts and a passing held-out comparison. This run supplies development evidence.

## Run design

- Freeze 32 prompts each from the published training splits of GSM8K, BANKING77, and SQuAD v1.1. Keep the upstream test and validation splits outside the run. Use bounded, seeded Hugging Face viewer samples and record the revisions, offsets, and hashes. Retain source licenses and attribution with the adapted tasks. [GSM8K](https://huggingface.co/datasets/openai/gsm8k) · [BANKING77](https://huggingface.co/datasets/PolyAI/banking77) · [SQuAD](https://huggingface.co/datasets/rajpurkar/squad)
- Run the same eight local Ollama digests as the authored panel at the same decoding settings. Score numeric answers, selected intent letters, and normalized extractive spans. Store the scalar scores and model digests. Keep model responses out of the artifacts.
- Compare the frozen E5 head to the train-selected fixed Qwen3.5 4B, seeded random, and the existing rules and Smart planners over the local roster. Preserve the existing checkpoint and leave the new rows outside fitting and calibration. Pair by prompt and bootstrap the question families, banking intents, and passage articles.

## Corpus availability

The three upstream training splits contain 105,075 question and answer records. Their answer keys allow local scoring, and their published records supply no candidate-model outcomes. A complete 20,000-prompt matrix across eight models would require 160,000 scored responses. The public development sample has its own artifact and contributes zero rows to checkpoint fitting. SQuAD adaptations retain CC BY-SA 4.0 provenance in the local freeze. The selected source rows remain in the ignored local data directory.

| Source | Upstream training rows | Local diagnostic |
| --- | ---: | --- |
| GSM8K | 7,473 | Final numeric answer |
| BANKING77 | 10,003 | Four-option intent recognition |
| SQuAD v1.1 | 87,599 | Normalized exact answer span |

Recent published score matrices do not satisfy the current release design. CodeRouterBench has 7,080 probing tasks across eight historical backends, compared with the 20,000-prompt threshold. DARS has 600 training questions across six models, with repeated responses and source-specific terms. RouteBalance reports separate four-model configurations and uses reference-grounded judge scores. Its 14,919 and 8,086 training-row counts do not demonstrate 20,000 shared prompts across eight models. [CodeRouterBench](https://huggingface.co/datasets/Lance1573/CodeRouterBench) · [DARS](https://huggingface.co/datasets/AIGNLAI/DARS) · [RouteBalance](https://huggingface.co/datasets/asdwb/route_balance_model_estimator)

## Frozen router results

The run scored all 768 prompt–model pairs on the eight pinned local builds. The frozen head and the train-selected fixed Qwen3.5 4B both passed 58 of 96. The observed oracle passed 74, a 16.7 percentage point gap over fixed Qwen3.5 4B with a paired 95% cluster bootstrap interval of 9.8 to 24.7 points.

| Policy | Exact passes |
| --- | ---: |
| Frozen E5 head | 58 / 96 |
| Fixed Qwen3.5 4B | 58 / 96 |
| Fixed Qwen3.5 2B | 51 / 96 |
| Static Rules | 51 / 96 |
| Static Smart | 45 / 96 |
| Seeded random | 29 / 96 |
| Observed oracle | 74 / 96 |

The head passed 30 of 32 banking intent tasks, 24 of 32 extraction tasks, and 4 of 32 math tasks. The corresponding oracle counts were 32, 29, and 13. The largest observed opportunity was on math. The experiment leaves the release comparison gate closed.

Local collection can turn the available answer keys into comparable scores. Before a full run, freeze canonical model mappings and a scoring protocol, allocate disjoint training, development, and test clusters, and measure generation time on the machine that will do the collection. Keep these 96 prompts outside the release training set. The development gate also needs the required fixed and empirical baselines and predeclared coverage and effect thresholds. [Release-candidate preflight](../training/towers/README.md)

## Prompt optimizer comparison design

Select eight distinct task families per source by sorting a hash of the task ID with a fixed seed. Compare the original text, the deterministic edit, and the result of the existing local Qwen3.5 2B rewrite adapter, including its automatic fallback. Use the same pinned Qwen3.5 4B answering model and decode settings for all three conditions. Reuse the answer score and measurements when two variants send identical text. Record pass counts, paired bootstrap intervals, changes and fallback counts, rewrite wall time, and Ollama token counts. The replay uses loopback only and stores scalar results without drafts or completions. These benchmark prompts already describe their tasks and output format. A gain on vague requests would need a separate evaluation.

For the routing comparison, use the same 24 fixtures and the existing Smart planner over the frozen eight-build catalog. Compare its top choice and score on the original and the Qwen preview. Count changes in the selected model and measure planning, generation, and rewrite time. Include editor tokens in the rewrite path’s total usage. The measurements describe a serial local benchmark, with model loads and cache effects.

## Prompt optimizer results

| Paired comparison | Original passes | Deterministic edit passes | Qwen rewrite passes |
| --- | ---: | ---: | ---: |
| Fixed Qwen3.5 4B answerer | 13 / 24 | 13 / 24 | 13 / 24 |
| Smart over the eight local models | 9 / 24 | — | 9 / 24 |

Qwen edited six prompts. Every comparison had zero pass-to-fail or fail-to-pass changes, and the Smart shortlist stayed on the same top model for all 24 prompts. The rewrite call took 2.78 seconds at the median and 5.01 seconds at p95. For Smart, the median measured path increased from 0.14 to 2.89 seconds with the rewrite. Across the 24 cases, the Smart path used 15,640 input and 151 output tokens. The rewrite path, including the editor, used 22,199 input and 3,752 output tokens.

An earlier fixed-model-only run scored 14 of 24 for each arm. Use the paired comparison within each run given the variation across runs. This sample supports retaining the editor as an optional preview. It supplies no measured downstream gain for optimizer fine-tuning and covers English text prompts with explicit output instructions. [Local optimizer report](../training/data/exports/routerlm-public-development/optimizer-report.json)

## Replay

Run `pnpm routerlm:public:data` to prepare or verify the local sample. A fresh sample uses only the fixed Hugging Face hosts and checks the published dataset revisions before and after fetching rows. It saves the sampled tasks and page hashes in `training/data/exports/routerlm-public-development/development.json`.

With [the eight-model local environment](run-local-models.md) running, use the frozen checkpoint and local E5 files from the authored panel. Run the following from PowerShell in the project root. Set `$pilotPythonPath` to the Linux package directory from the [pilot reproduction guide](../training/towers/PILOT.md).

```powershell
node --import tsx training/towers/pilot.ts public-capture
node --import tsx training/towers/pilot.ts public-embedding-input |
  wsl -d Ubuntu --exec env "PYTHONPATH=$pilotPythonPath" python3 -B training/towers/pilot-encode.py training/data/exports/routerlm-pilot/e5 |
  Set-Content -Encoding utf8 training/data/exports/routerlm-public-development/embeddings.json
pnpm routerlm:public:eval
```

When Windows cannot reach the Ollama origin, build the runner and capture from WSL2. Set `$pilotNode` to the full Linux path of the WSL2 Node executable.

```powershell
node --input-type=module -e 'import { build } from "esbuild"; await build({entryPoints:["training/towers/pilot.ts"],outfile:"training/data/exports/routerlm-public-development/runner.mjs",bundle:true,platform:"node",format:"esm",target:"node22",external:["yaml"]})'
wsl -d Ubuntu --exec $pilotNode training/data/exports/routerlm-public-development/runner.mjs public-capture
```

Capture skips scored rows on rerun. Evaluation checks the frozen checkpoint hash and requires all 768 cells. It writes a report without creating new weights.

Run the optimizer comparison after capturing the panel. It checks the frozen dataset, model digests, and Ollama version and writes `optimizer-report.json` in the same directory.

```powershell
node --import tsx training/towers/optimizer-eval.ts
```

When Ollama is only reachable from Ubuntu, use the same `$pilotNode` as above.

```powershell
node --input-type=module -e 'import { build } from "esbuild"; await build({entryPoints:["training/towers/optimizer-eval.ts"],outfile:"training/data/exports/routerlm-public-development/optimizer.mjs",bundle:true,platform:"node",format:"esm",target:"node22",external:["yaml"]})'
wsl -d Ubuntu --exec $pilotNode training/data/exports/routerlm-public-development/optimizer.mjs
```
