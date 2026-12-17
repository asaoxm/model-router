# RouterLM local training study

The previous frozen head tied the strongest fixed option when moved from authored examples to public benchmark prompts. This study measures whether collecting representative training outcomes changes the result. It is an offline checkpoint experiment.

## Design

- Freeze 48 training prompts and 24 held-out prompts per source from GSM8K, BANKING77, and SQuAD. Sample the publishers’ `train` splits for training and their `test` or `validation` splits for evaluation. Exclude previously examined prompt clusters, BANKING77 intents, and SQuAD article families. The dataset viewer throttled requests, so the study uses the publishers’ pinned JSONL, CSV, and JSON files. The manifest records revision, file SHA-256, license, and attribution for each source. [GSM8K](https://github.com/openai/grade-school-math) · [BANKING77](https://github.com/PolyAI-LDN/task-specific-datasets/tree/master/banking_data) · [SQuAD](https://rajpurkar.github.io/SQuAD-explorer/)
- Collect 1,728 objective scores using the same eight Ollama builds as the previous panel. Hold the decode settings constant. Save model digests, scalar labels, and elapsed time for each response.
- Fit the E5 two-tower head and lightweight text baselines using training rows only. Compare with the previous frozen head, the best fixed model on training, the train-only task-category specialist, existing static Rules and Smart, and seeded random. Report first-choice passes, whether the first three choices include a passing response, observed oracle regret, and paired intervals on held-out outcomes. The category specialist receives benchmark task metadata.
- The release gate stays in force. This small English text panel uses specific local quantizations and covers arithmetic, banking intent, and extractive question answering. Release evaluation needs a broader approved corpus, canonical model mappings, and separate release holdouts.

Collection and fitting live in `training/towers/`. Run `pnpm verify` and reproduce the held-out report before publishing results.

## Results on November 30, 2026

Eight local builds completed all 1,728 prompt–model pairs. The fit used 1,152 training labels and 1,261 within-prompt preferences. Held-out evaluation used 576 labels across 72 prompts and 63 families. The new head's combined training loss fell from 0.930 to 0.174. Independent fits from the same bytes reproduced checkpoint SHA-256 `dd8e51eb317c82c5dba46fff72944f47a359f156428c8c57355492362c5e8b64`. [Checkpoint](../training/data/exports/routerlm-local-study/checkpoint.json) · [Evaluation artifact](../training/data/exports/routerlm-local-study/report.json)

The exported head passed ONNX Runtime CPU parity at batch sizes 1 and 8. The maximum absolute difference from TypeScript was `1.01e-6`, below the `2e-6` tolerance. [ONNX head](../training/data/exports/routerlm-local-study/head.onnx)

| Policy | First choice passes | At least one passing choice in first three |
| --- | ---: | ---: |
| Task-category specialist | 50 / 72 | 58 / 72 |
| Train-selected fixed Qwen3.5 4B | 49 / 72 | 53 / 72 |
| Previous frozen E5 head | 49 / 72 | 57 / 72 |
| Hashed-text logistic model | 48 / 72 | 53 / 72 |
| New E5 head | 46 / 72 | 56 / 72 |
| Fixed Qwen3.5 2B | 44 / 72 | 44 / 72 |
| Static Rules | 44 / 72 | 46 / 72 |
| Static Smart | 35 / 72 | 54 / 72 |
| Seeded random | 31 / 72 | 54 / 72 |
| Observed oracle | 59 / 72 | 59 / 72 |

The fixed ranking uses the three highest scoring models on training for its shortlist. Fixed Qwen3.5 2B provides one choice and Rules can provide fewer than three. A prompt only counts in the shortlist column when a listed model actually passed.

The new head trailed fixed Qwen3.5 4B on first-choice accuracy by 4.2 percentage points. Its paired 95% cluster bootstrap interval ran from −11.6 to +4.1 points. The category specialist's advantage over fixed Qwen was 1.4 points, with an interval from −7.4 to +10.8 points. The observed oracle exceeded the specialist by 12.5 points, with an interval from 5.4 to 20.6 points. Math accounted for five of those nine additional oracle passes. The results support keeping the checkpoint in offline evaluation.

Collection took about 8.5 minutes of measured Ollama request time on the RTX 4070 laptop. At that rate, a complete 20,000-by-eight matrix would take about 13 hours of generation alone on these prompt lengths and settings. A release corpus needs broader tasks, reviewed exact-build identities, and room for independent development and test sets. [Release preflight and sources](../training/towers/README.md)

## Replay locally

From the project root, run the following to verify inputs and reproduce the fitted checkpoint from the captured scores.

```powershell
pnpm routerlm:study:data
pnpm routerlm:study:fit
```

The study needs the 96-prompt exclusion manifest and the earlier frozen eight-model checkpoint. For a fresh checkout, restore those from the [earlier panel instructions](run-local-models.md) and [public development replay](routerlm-public-development.md).

To collect and encode the pilot again, start the eight pinned builds and set `$pilotNode` and `$pilotPythonPath` using the [local setup guide](run-local-models.md) and [encoder setup](../training/towers/PILOT.md).

```powershell
node --input-type=module -e 'import { build } from "esbuild"; await build({entryPoints:["training/towers/pilot.ts"],outfile:"training/data/exports/routerlm-local-study/study.mjs",bundle:true,platform:"node",format:"esm",target:"node22",external:["yaml"]})'
wsl -d Ubuntu --exec $pilotNode training/data/exports/routerlm-local-study/study.mjs study-capture
node --import tsx training/towers/pilot.ts study-embedding-input |
  wsl -d Ubuntu --exec env "PYTHONPATH=$pilotPythonPath" python3 -B training/towers/pilot-encode.py training/data/exports/routerlm-pilot/e5 |
  Set-Content -Encoding utf8 training/data/exports/routerlm-local-study/embeddings.json
pnpm routerlm:study:fit
```

To replay the ONNX parity check with the same Python environment, run the following from PowerShell.

```powershell
Get-Content -Raw training/data/exports/routerlm-local-study/onnx-fixture.json |
  wsl -d Ubuntu --exec env "PYTHONPATH=$pilotPythonPath" python3 -B training/towers/export/smoke.py --kind pilot training/data/exports/routerlm-local-study/head.onnx
```

Capture verifies the previous panel’s model digests and resumes from the saved model shards. If a force-stopped capture leaves `capture.lock`, confirm that its process has exited before removing the lock and restarting. The source cache, scalar score files, embeddings, and fitted head stay under the ignored local training-data directories.
