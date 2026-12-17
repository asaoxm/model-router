# RouterLM release corpus inventory

December 1, 2026. The release preflight requires observed outcomes for at least 20,000 eligible training prompts and eight canonical model builds. This inventory measures how much source material is available before committing local GPU time.

## Plan

- Pin three publisher training files and preserve their notices. GSM8K supplies numeric reasoning, CLINC150 supplies intent classification, and SQuAD 1.1 supplies short-answer extraction. Keep source test and validation prompts outside the inventory. [GSM8K](https://github.com/openai/grade-school-math) · [CLINC150](https://github.com/clinc/oos-eval) · [SQuAD](https://rajpurkar.github.io/SQuAD-explorer/)
- Measure normalized duplicates, near-duplicate clusters, privacy-screen exclusions and the collector's context limit on the actual files. Keep SQuAD questions from the same article together, preserve the existing 70/10/10/10 allocation, and exclude material already used in diagnostic evaluations. Publish counts and input checksums.
- Keep an entire additional dataset for independent evaluation. Confirm its license and scoring before freezing the release design. Proposed development gate defaults are a three percentage point practical gap, at least 1,000 matched prompts, and at least 80% matched coverage. Final evaluation uses a separately locked set.
- Confirm exact model identity and benchmark format before producing labels. The output of this step is an inventory. The release gate counts observed prompt–model outcomes with reviewed provenance.

This first corpus covers three English text task categories. It cannot establish quality on multimodal, coding, open-ended, or hosted-model requests. Those need their own matched evaluation.

## Measured inventory

| Source | Publisher training rows | Selected for training | Development | Calibration | Final test |
| --- | ---: | ---: | ---: | ---: | ---: |
| GSM8K | 7,473 | 5,224 | 738 | 738 | 739 |
| CLINC150 | 15,000 | 10,211 | 1,485 | 1,092 | 2,085 |
| SQuAD 1.1 | 87,599 | 17,453 | 1,845 | 1,845 | 2,549 |
| **Total retained** | | **32,888** | **4,068** | **3,675** | **5,373** |

The inventory dropped 32 previously scored GSM8K questions and all 4,029 questions from SQuAD articles used in the earlier public diagnostic. It screened the remaining material for known secret and contact patterns and checked the rendered prompt against the collector's context reserve. A deterministic cap selects up to 56 usable questions per SQuAD article. Near-duplicate clustering operates on source utterances or questions before prompt templates are added and retains one row per cluster. The deduplication also considers 308 previously frozen evaluation or regression prompts. Split assignment groups SQuAD by article, CLINC150 by intent, and GSM8K by prompt cluster. [Counts, input pins, and inventory checksum](../training/data/exports/routerlm-release-inventory/report.json)

To replay, use `pnpm routerlm:release:inventory` once the pinned files are in `training/data/cache/routerlm-release-inventory/`. Save them as `gsm8k.jsonl`, `clinc150.json`, and `squad.json`. The command verifies SHA-256 before parsing and expects the earlier public diagnostic and data freeze. `inventory.json` stores provenance, IDs, split groups, and hashes. Keep the source notices with the local cache. [GSM8K file](https://raw.githubusercontent.com/openai/grade-school-math/3101c7d5072418e28b9008a6636bde82a006892c/grade_school_math/data/train.jsonl) · [CLINC150 file](https://raw.githubusercontent.com/clinc/oos-eval/828f8093932c8fe6ca7936c3d2e52903b1c523de/data/data_full.json) · [SQuAD file](https://raw.githubusercontent.com/rajpurkar/SQuAD-explorer/58c277adb073cc43fca93ffb65d6b4a5048f9a90/dataset/train-v1.1.json) · [Data freeze](../training/data/README.md) · [Public diagnostic](routerlm-public-development.md)

## Release prerequisites

- Freeze the exact checkpoint and Ollama digest for each of eight candidates. The frozen catalog lacks Granite 4 350M and gives Qwen3.5 0.8B no active offer for evaluation. A release evaluation needs verified local offers in a separate frozen catalog or an alternative set of eight exact, eligible builds. [Preflight rules](../training/towers/README.md)
- Select a balanced training cohort from the inventory. Pin the prompt templates and scoring logic, including SQuAD span normalization. Preserve each source's revision, license and row ID when converting collected scores to the release format. Keep calibration and final-test assignments unopened during training. [Portable collection guide](routerlm-score-collection.md)
- Review an independent development panel. Social IQa validation has 1,954 labeled questions under a publisher CC BY 4.0 declaration. Keep questions from the same scenario together. For broader checks, Google IFEval supplies verifiable instruction-following tasks and CRUXEval-O supplies static code-output prediction tasks. Filter both to validated scorers before freezing them. Public source separation leaves model pretraining exposure unknown. [Social IQa card](https://huggingface.co/datasets/allenai/social_i_qa) · [IFEval data](https://huggingface.co/datasets/google/IFEval/blob/966cd89545d6b6acfd7638bc708b98261ca58e84/README.md) · [CRUXEval data](https://huggingface.co/datasets/cruxeval-org/cruxeval)

## One-machine collection plan

Render runnable diagnostic jobs from the identity-checked inventory and freeze the exact objective scorers. Keep previous collection manifests replayable. Run a bounded sample across all eight builds on the RTX 4070 laptop, measure throughput, and leave the larger corpus available in resumable batches. Keep the released catalog and the diagnostic collection in separate locations. [Local runbook](routerlm-run-local-end-to-end.md)
