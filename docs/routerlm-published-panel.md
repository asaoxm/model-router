# RouterLM published score panel

The local study collected eight scores per prompt. The next data step tests whether a larger published matrix can provide comparable labels without new provider calls. The intake and evaluation run offline after the initial public download.

## Design

- Pin eight published MMLU-ProX English prediction runs to a dataset revision. Compare model names and decoding metadata against the documented panel. Use the history, economics, and business English shards where all eight models are present. Project scalar exact-match scores and sanitized task inputs. Preserve publisher and upstream attribution. [Prediction release](https://huggingface.co/datasets/gililior/mmlu-prox-eval-predictions) · [MMLU-ProX](https://huggingface.co/datasets/li-lab/MMLU-ProX)
- Admit original MMLU question lineage from those subjects for this diagnostic. Join model scores only when the source question ID, document hash, prompt hash, target hash, and rendered question agree. Group similar inputs and prior cohort exclusions before assigning train, development, and sealed splits. The prediction protocol is five-shot. The router sees the question and choices so the shared demonstrations supply no input features. [Original MMLU release](https://huggingface.co/datasets/cais/mmlu) · [MMLU-Pro lineage](https://papers.nips.cc/paper/2024/file/ad236edc564f3e3156e1b2feafb99a24-Paper-Datasets_and_Benchmarks_Track.pdf)
- Fit the fixed, topic-conditioned, and hashed-text baselines on the diagnostic train split. Compare against seeded random and the observed oracle on the development split. The release preflight still requires exact build provenance, additional comparable question families, and an independently approved development design.

The intake tool and diagnostics live under `training/towers/`. Check deterministic replay and run `pnpm verify` after implementation.

## Results

The eight runs each published 2,014 questions across business, economics, and history. Source screening held 1,034 questions with other lineage. The remaining **980 questions matched across all eight models**, producing **7,840 binary scores**. The diagnostic fit used 695 prompts. Development used 180 prompts, and the remaining 105 stayed outside fitting and evaluation. The panel and report reproduced byte-for-byte from the local projection cache. [Panel manifest](../training/data/exports/routerlm-published-panel/panel.json) · [Evaluation report](../training/data/exports/routerlm-published-panel/report.json)

| Policy | First choice passed | A top-three choice passed |
| --- | ---: | ---: |
| Fixed ranking led by Gemma 3 27B | 115 / 180 | 141 / 180 |
| Hashed-text logistic model | 115 / 180 | 141 / 180 |
| Subject specialist | 109 / 180 | 141 / 180 |
| Seeded random | 78 / 180 | 119 / 180 |
| Observed oracle | 154 / 180 | 154 / 180 |

The text model selected the same first choice as the fixed ranking on all 180 prompts. Leaving business, economics, or history out of fitting also produced no first-choice gain over the corresponding train-selected fixed ranking. The oracle passed 39 more prompts than the primary fixed ranking. That difference was 21.7 percentage points with a paired 95% bootstrap interval of 15.6 to 27.8 points.

The eight publisher runs use the same question, prompt, and answer hashes, scoring protocol, context limit, and generation settings. Their model revision fields are empty. These English multiple-choice labels describe performance under the publisher's five-shot, 512-generated-token setup. The release corpus still needs exact checkpoint provenance, broader task coverage, and enough comparable training examples. [Release gate](../training/towers/README.md)

## Replay

Run `pnpm routerlm:published` from the project root to reproduce the report using the saved projections. The command also checks the local canonical model IDs and uses the three earlier cohort files to screen for overlap.

Use `pnpm routerlm:published --fetch` to populate a fresh cache. It downloads roughly 125 MB from the pinned Hugging Face repository and checks each file against its published Git blob ID. The local cache stores safe question-and-choice text, scalar scores, and provenance. The evaluation artifact withholds the sealed split's scores. Both directories are ignored by version control.

When Windows cannot reach Hugging Face, you can run the download with Node in WSL2. Set `$pilotNode` to the full Linux Node executable path.

```powershell
New-Item -ItemType Directory -Force training/data/exports/routerlm-published-panel | Out-Null
node --input-type=module -e 'import { build } from "esbuild"; await build({entryPoints:["scripts/routerlm-published-panel.ts"],outfile:"training/data/exports/routerlm-published-panel/runner.mjs",bundle:true,platform:"node",format:"esm",target:"node22",external:["yaml"]})'
wsl -d Ubuntu --exec $pilotNode training/data/exports/routerlm-published-panel/runner.mjs --fetch
```
