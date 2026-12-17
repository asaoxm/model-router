# RouterLM data assembly

`pnpm routerlm:data` rebuilds the freeze from the local cache. Add `--fetch-autobench` to retrieve the three pinned publisher files on a new checkout. The importer verifies SHA‑256 before parsing. The manifest records catalog and dataset revisions, accepted licenses and held sources, exact and near-duplicate grouping, candidate matches, comparison protocols, and frozen prompt and model-family assignments.

The November 29, 2026 freeze contains **248 external evaluation prompts with scores across 20 mapped models** and **4,854 scalar judge scores**. Each included prompt has outcomes for at least eight models. Four source prompts tripped the coarse privacy screen and were quarantined along with their scores. Of the 5,428 matrix rows, the importer separately excluded 388 later-protocol rows and 107 empty or unusable scores. The 60 in-repo smoke prompts remain regression material. [AutoBench release and license](https://huggingface.co/datasets/AutoBench/router-benchmark-2026-10#license)

The AutoBench dataset is reserved for external evaluation. Its scores are normalized to 0–1 and identified as judge scores. Model answers and judge analyses are outside the exported schema. Training-eligible coverage remains **0 prompts across 0 models**. The freeze provides a held-out panel for the next approved evaluation wave.

The publisher's AutoBench files use CC BY 4.0 for the authored questions and scalar outcomes. The cache and generated exports stay local and are ignored by version control. The question, matrix, and model pool hashes are pinned in `sources.ts`. The matrix has additional fields in the original download. The importer projects only the prompt ID, canonical model ID, scoring protocol, label class, and scalar score.

- `exports/freeze.json` contains coverage, source and candidate provenance, hashed prompt IDs, and split assignments.
- `exports/corpus.json` contains the curated public fixture text and scalar outcomes. Treat it as evaluation input.
- `pnpm routerlm:eval` uses the local freeze and question cache to reproduce the Wave 3 diagnostic. It writes `exports/wave-3-evaluation.json` with aggregate metrics and hashed prompt selections. [Wave 3 evaluation](../../docs/routerlm-wave-3.md)
- `sources.ts` records which outside sources require additional license or provenance work. Add a reviewed source there before importing it.
