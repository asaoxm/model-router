# Portable RouterLM score collection

The learned router needs more comparable prompt–model scores before release. This work packages local generation as a resumable job that can run in separate directories on different machines.

## Plan

- Freeze the task source, objective scorers, eight model tags and full Ollama digests, runtime version, and decode options into a job manifest. Divide model–task pairs into deterministic shards. Use the eight builds already measured in the local study.
- Run bounded shard assignments against loopback Ollama. Save completed binary judgments atomically, keep generated answers out of the artifacts, and preserve the worker label and elapsed time for each score.
- Accept matching score files from another workspace or machine. Verify their job and shard identities, preserve completed rows, and reject conflicting labels. Check that interruption and repeat imports retain the same coverage.
- Score a fresh 24-task first-party smoke set across all eight builds. Use two separate worker directories to test interrupted collection and merging. The smoke test validates collection. Release eligibility still depends on the reviewed sources, exact model identities, and development design. [RouterLM release preflight](../training/towers/README.md)

## Prepare a job

From the checkout root, create the manifest and a standalone Node runner. The default manifest uses 24 authored diagnostic tasks. The initializer reads the model identities and Ollama version from the earlier local study.

```powershell
pnpm routerlm:collect init
pnpm routerlm:collect:bundle
pnpm routerlm:collect status
```

The output directory is `training/data/exports/routerlm-collection/`. For a different diagnostic corpus, pass `--dataset path-to-dataset.json` to the initializer. The file uses `{source, tasks}` with source identity, revision, license, attribution, and `use: "diagnostic"`. Tasks use the authored pilot format and its objective scorers. Test-split rows stay out of collection. `--tasks-per-shard` controls the shard size before the manifest is frozen. A different manifest needs a separate job directory. [Task format](../training/towers/local-collection.ts) · [Example prompts](../training/towers/collection-sample.ts)

## Run on the worker machines

Put the same `manifest.json` and `collector.mjs` in a job folder on each machine. The worker needs Node.js 22 or later and the same locally installed Ollama version and model digests. Run the command where it can reach that machine's loopback Ollama. If Ollama runs under Ubuntu, use the Linux Node executable. The collector verifies the assigned models before sending prompts. [Local Ollama startup](run-local-models.md)

```bash
node collector.mjs status --job .
node collector.mjs run --job . --shards 0-3 --worker laptop --max-cells 96 --max-seconds 300
```

For the default smoke job, assign shards 0–3 to the first worker and 4–7 to the second. Each shard scores one pinned build on all 24 tasks. Larger jobs assign contiguous chunks of tasks within each model. Reuse the same worker directory and assignment to resume. The collector skips committed scores and retries a cell if its request was interrupted before the save. A force-stopped process can leave `collection.lock`. Remove that file only after confirming the local worker has exited.

## Combine scores

Copy each worker's `scores/` files to a separate staging folder on the coordinator. The manifest already contains the public or authored task inputs. Score files hold task IDs, binary judgments, worker labels, elapsed time, and manifest and model identities.

```powershell
pnpm routerlm:collect merge --from worker-laptop\scores
pnpm routerlm:collect merge --from worker-5070\scores
pnpm routerlm:collect status
```

The coordinator accepts matching repeated scores and keeps their original provenance. Conflicting or out-of-assignment scores fail validation. Compare `completePrompts`, `capturedCells`, and `completeShards` against the job totals.

## Verified smoke run

The first worker directory saved seven scores, stopped at its configured limit, and resumed with the remaining 89. The second directory produced 96. The coordinator merged **192 scores across eight shards and 24 complete prompts**. Reimporting both folders added zero scores. A deliberately changed label was rejected, and the merged score files kept the same checksum. Both assignments ran on the same laptop in separate directories. The standalone bundle also verified the WSL runtime and skipped a completed assignment. [Verification report](../training/data/exports/routerlm-collection-smoke/smoke-verification.json)

The 192 calls took 212 seconds of measured generation time. For the same task mix and hardware, a complete 20,000-by-eight matrix would take roughly 49 hours of generation at that rate. The earlier shorter-question study ran faster. The next release milestone is a reviewed corpus and a frozen development design, with collection measured on the hardware that will run it. [Earlier local study](routerlm-local-training-study.md) · [Release preflight](../training/towers/README.md)
