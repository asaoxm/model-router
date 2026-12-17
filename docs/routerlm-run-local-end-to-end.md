# Run ModelRouter and RouterLM on this laptop

Run the commands from PowerShell 7 in the Windows checkout. Next.js, data preparation, and checkpoint fitting run on Windows. Ubuntu WSL2 runs Ollama, score collection, and the optional Python encoder and ONNX checks. Model inference and fitting run locally without API keys. Installing packages, downloading model weights, and preparing missing public datasets require internet access.

## 1. Start ModelRouter

```powershell
Set-Location 'C:\Users\aditya\Documents\Codex\2026-11-28\router'
node --version
pnpm --version
if (-not (Test-Path '.\node_modules\.bin\next.cmd')) { pnpm install --frozen-lockfile }
if (-not (Test-Path '.env.local')) { Copy-Item .env.example .env.local }
$env:pnpm_config_verify_deps_before_run = 'false'
$env:NEXT_PUBLIC_USE_MOCKS = 'false'
pnpm dev --hostname 127.0.0.1
```

Keep the server terminal open. Use another PowerShell terminal in the same directory for these checks and the rest of this guide. [Dashboard](http://127.0.0.1:3000/dashboard) · [Playground](http://127.0.0.1:3000/dashboard/playground) · [Project startup and API guide](run-local.md)

```powershell
Set-Location 'C:\Users\aditya\Documents\Codex\2026-11-28\router'
$env:pnpm_config_verify_deps_before_run = 'false'
Invoke-RestMethod 'http://127.0.0.1:3000/health'
Invoke-RestMethod 'http://127.0.0.1:3000/ready'
$request = @{ prompt = 'Hi' } | ConvertTo-Json
$picks = Invoke-RestMethod 'http://127.0.0.1:3000/admin/api/routing/recommend' -Method Post -ContentType 'application/json' -Body $request
$picks.overall | Select-Object modelId, providerId
```

The recommendation check plans a request. Actual hosted chat requires the selected provider's credentials.

## 2. Start Ollama in Ubuntu

```powershell
$pilotNode = '/home/aero/.nvm/versions/node/v24.15.0/bin/node'
wsl -d Ubuntu --exec $pilotNode --version
wsl -d Ubuntu --exec curl -fsS http://127.0.0.1:11434/api/version
```

If the version check cannot connect, open a separate PowerShell terminal and start the installed loopback service. Leave the terminal open during inference. The score collector uses Ollama `0.40.18` and checks its exact version and model digests against the job manifest. [Local model setup](run-local-models.md)

```powershell
wsl -d Ubuntu --exec sh -lc 'base="$HOME/.local/share/modelrouter/inference"; exec env OLLAMA_HOST=127.0.0.1:11434 OLLAMA_MODELS="$base/models" OLLAMA_NO_CLOUD=1 "$base/ollama-v0.40.18/bin/ollama" serve'
```

Back in the work terminal, verify the eight full digests. Pull only missing models. Ollama's short Qwen tags can point to newer builds, so restore those two from the explicit registry tags below. Copy a verified build to its expected local name only when that name is missing. [Ollama Qwen3.5 tag list](https://ollama.com/library/qwen3.5/tags) · [Recorded local builds](../training/towers/preview-ollama-roster.ts)

```powershell
$ollamaWsl = '/home/aero/.local/share/modelrouter/inference/ollama-v0.40.18/bin/ollama'
$expected = [ordered]@{
  'qwen3.5:2b' = '0689d44085e06d165161a8a9a1731344278cfb5aade63a3c3dbdb48ab54b130a'
  'qwen3.5:0.8b' = 'de63045f29755d4721c09d54c9b45c2dadb644f4fd7d604d4cac90d96049971c'
  'granite4:350m' = '5eee845b49c4b72ef9e385463a1e2ea9f6f937e08b019f3bbecec12bc1927221'
  'qwen3.5:4b-q4_K_M' = 'd8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04'
  'phi4-mini:3.8b' = '78fad5d182a7c33065e153a5f8ba210754207ba9d91973f57dffa7f487363753'
  'ministral-3:3b' = 'f04aa1c738f64e13c625b82ae92504fc0260fa6723b509ed1ece0fa188179b1d'
  'qwen2.5-coder:7b' = 'dae161e27b0e90dd1856c8bb3209201fd6736d8eb66298e75ed87571486f4364'
  'mistral:7b-instruct-v0.3-q4_K_M' = '6577803aa9a036369e481d648a2baebb381ebc6e897f2bb9a766a2aa7bfbc1cf'
}
$registryTags = @{ 'qwen3.5:2b' = 'qwen3.5:2b-q8_0'; 'qwen3.5:0.8b' = 'qwen3.5:0.8b-mtp-q8_0' }
$installed = (wsl -d Ubuntu --exec curl -fsS http://127.0.0.1:11434/api/tags | ConvertFrom-Json).models
if ($LASTEXITCODE -ne 0) { throw 'Could not read the Ollama model inventory' }
foreach ($tag in $expected.Keys) {
  $present = $installed | Where-Object name -CEQ $tag
  if ($present) {
    if ($present.digest -cne $expected[$tag]) { throw "Installed digest differs for $tag" }
    continue
  }
  $registryTag = $registryTags[$tag] ?? $tag
  if ($registryTag -notin $installed.name) {
    wsl -d Ubuntu --exec $ollamaWsl pull $registryTag
    if ($LASTEXITCODE -ne 0) { throw "Ollama pull failed for $registryTag" }
  }
  $installed = (wsl -d Ubuntu --exec curl -fsS http://127.0.0.1:11434/api/tags | ConvertFrom-Json).models
  $downloaded = $installed | Where-Object name -CEQ $registryTag
  if ($downloaded.digest -cne $expected[$tag]) { throw "Registry digest differs for $registryTag" }
  if ($registryTag -cne $tag) {
    wsl -d Ubuntu --exec $ollamaWsl cp $registryTag $tag
    if ($LASTEXITCODE -ne 0) { throw "Ollama copy failed for $tag" }
  }
}
(wsl -d Ubuntu --exec curl -fsS http://127.0.0.1:11434/api/tags | ConvertFrom-Json).models | Select-Object name, digest
```

## 3. Try prompt optimization and learned routing preview

Open Playground, enter a prompt, and choose **Optimize prompt**. To check whether the Windows console can reach WSL Ollama, run the first command. The editor uses the local Qwen3.5 2B model when reachable and a deterministic editor otherwise. [Prompt optimizer](decisions/0022-routerlm-prompt-preview.md)

```powershell
Invoke-RestMethod 'http://127.0.0.1:11434/api/version' -TimeoutSec 5
pnpm routerlm:preview:wsl 'How are you?'
pnpm routerlm:preview:wsl 'Plan a complex TypeScript migration. Research the latest official API changes, compare alternatives, and include testing and rollback.'
@'
{"prompt":"Compare a video with a screenshot and return the findings as JSON.","inputModalities":["video","image"],"response_format":{"type":"json_schema"}}
'@ | pnpm routerlm:preview:wsl --json
```

The preview reports the top choices, setup requirements, and whether research, planning, or decomposition would help. The third example tests model eligibility from media and output-format metadata. It passes no media files to the planner. [Preview fields and model eligibility](routerlm-catalog-preview.md)

## 4. Prepare the public corpus inventory

The files are already cached on this laptop. Run the first block to reuse them or restore a missing input. Each dataset is pinned to a publisher revision and the inventory verifies its content checksum before parsing.

```powershell
$cache = 'training/data/cache/routerlm-release-inventory'
New-Item -ItemType Directory -Path $cache -Force | Out-Null
$files = @{
  'gsm8k.jsonl' = 'https://raw.githubusercontent.com/openai/grade-school-math/3101c7d5072418e28b9008a6636bde82a006892c/grade_school_math/data/train.jsonl'
  'gsm8k-license.txt' = 'https://raw.githubusercontent.com/openai/grade-school-math/3101c7d5072418e28b9008a6636bde82a006892c/LICENSE'
  'clinc150.json' = 'https://raw.githubusercontent.com/clinc/oos-eval/828f8093932c8fe6ca7936c3d2e52903b1c523de/data/data_full.json'
  'clinc150-license.txt' = 'https://raw.githubusercontent.com/clinc/oos-eval/828f8093932c8fe6ca7936c3d2e52903b1c523de/LICENSE'
  'squad.json' = 'https://raw.githubusercontent.com/rajpurkar/SQuAD-explorer/58c277adb073cc43fca93ffb65d6b4a5048f9a90/dataset/train-v1.1.json'
}
foreach ($item in $files.GetEnumerator()) {
  $target = Join-Path $cache $item.Key
  if (-not (Test-Path -LiteralPath $target)) {
    curl.exe -fsS --max-time 90 --output "$target.part" $item.Value
    if ($LASTEXITCODE -ne 0) { throw "Could not fetch $($item.Key)" }
    Move-Item -LiteralPath "$target.part" -Destination $target
  }
}
pnpm routerlm:public:data
if (-not (Test-Path 'training/data/exports/freeze.json') -or -not (Test-Path 'training/data/exports/corpus.json')) {
  pnpm routerlm:data --fetch-autobench
}
pnpm routerlm:release:inventory
```

The command writes `inventory.json` and `report.json` under `training/data/exports/routerlm-release-inventory/`. The measured inventory has 32,888 prospective training prompts. Keep source attribution with the cache, including the SQuAD license and Wikipedia lineage. [Corpus report](routerlm-release-corpus.md) · [SQuAD attribution and license](https://rajpurkar.github.io/SQuAD-explorer/)

## 5. Capture and resume a smoke job

The smoke uses 24 authored tasks and all eight installed builds. It reads exact build IDs from the local study's `outcomes.json`. Step 6 can rebuild the study if the file is missing.

```powershell
$smokeJob = 'training/data/exports/routerlm-collection'
pnpm routerlm:collect init --job $smokeJob
pnpm routerlm:collect:bundle "$smokeJob/collector.mjs"
wsl -d Ubuntu --exec $pilotNode "$smokeJob/collector.mjs" run --job $smokeJob --shards 0-7 --worker laptop --max-cells 192 --max-seconds 1800
pnpm routerlm:collect status --job $smokeJob
```

Expect `capturedCells: 192`, `completePrompts: 24`, and `completeShards: 8`. To resume, rerun the same `run` command with the same job path and assignment. Each saved score is retained. If a force-stop leaves `collection.lock`, inspect the recorded Ubuntu process before removing it. [Sharding and merging](routerlm-score-collection.md)

```powershell
$scoreLock = Join-Path $smokeJob 'collection.lock'
$collectorPid = [int](Get-Content -Raw -LiteralPath $scoreLock)
wsl -d Ubuntu --exec ps -p $collectorPid -o pid,args
# Once the collector has exited, remove its stale lock.
# Remove-Item -LiteralPath $scoreLock
```

### Run the public sample and the larger job

The sample has 144 prompts and 1,152 model calls. The larger job has 20,000 training prompts, 1,200 development prompts, and 169,600 calls across eight builds. Both read the same three pinned publisher files. Their development groups are disjoint. The selected prompts cover English arithmetic, intent classification, and extraction. The collector uses numeric, letter, and normalized answer-span scoring. A documented Ollama repeat-limit abort counts as a failed answer because it supplies no completion. Other local HTTP failures leave the cell pending and stop the batch. [Data and exclusions](routerlm-release-corpus.md)

Run Section 4 before preparing these jobs. If the local study artifacts are missing, restore them from Section 6 first. Set `$pilotNode` as in Section 2 and keep Ollama running.

```powershell
$collectionBase = 'training/data/exports/routerlm-release-inventory'
$sampleJob = "$collectionBase/local-sample"
$fullJob = "$collectionBase/local-full"
$collector = "$collectionBase/collector.mjs"
pnpm routerlm:release:inventory --prepare-collection
if ($LASTEXITCODE -ne 0) { throw 'Corpus preparation failed' }
pnpm routerlm:collect init --job $sampleJob --dataset "$collectionBase/local-sample.dataset.json" --tasks-per-shard 32
if ($LASTEXITCODE -ne 0) { throw 'Sample preparation failed' }
pnpm routerlm:collect init --job $fullJob --dataset "$collectionBase/local-full.dataset.json" --tasks-per-shard 64
if ($LASTEXITCODE -ne 0) { throw 'Full job preparation failed' }
pnpm routerlm:collect:bundle $collector
if ($LASTEXITCODE -ne 0) { throw 'Collector bundling failed' }
pnpm routerlm:local-builds --job $sampleJob
```

Run the sample first. Repeating the command skips saved cells. The offline evaluator fits its baselines from the training rows and compares them with Rules, Smart, and the measured oracle on the development rows. It needs every expected score and writes `evaluation.json` inside the job directory.

```powershell
wsl -d Ubuntu --exec $pilotNode $collector run --job $sampleJob --all-shards --worker laptop --max-cells 1152 --max-seconds 1800
pnpm routerlm:collect status --job $sampleJob
pnpm routerlm:collect:eval --job $sampleJob
```

Use this loop for the longer job. It uses one GPU and restarts a bounded collection pass every 12 hours or 100,000 new cells. Leaving the terminal open allows it to continue. The same block resumes a stopped job. If WSL or PowerShell was force-stopped, inspect the process behind any `collection.lock` in `$fullJob` using the smoke-job procedure above before restarting.

```powershell
do {
  $json = wsl -d Ubuntu --exec $pilotNode $collector run --job $fullJob --all-shards --worker laptop --max-cells 100000 --max-seconds 43200
  if ($LASTEXITCODE -ne 0) { throw 'Collection stopped. Check Ollama, then rerun the same block.' }
  $state = $json | Out-String | ConvertFrom-Json
  $state | Select-Object captured, capturedCells, expectedCells, completeShards, totalShards
  if ($state.captured -eq 0 -and $state.capturedCells -lt $state.expectedCells) { throw 'The batch made no progress.' }
} while ($state.capturedCells -lt $state.expectedCells)
pnpm routerlm:collect:eval --job $fullJob
```

Check progress from a second PowerShell window through `pnpm routerlm:collect status --job training/data/exports/routerlm-release-inventory/local-full`. Collection walks models in order, so `capturedCells` advances before `completePrompts` does. The 21,200-prompt matrix is a local diagnostic for these exact builds and task types. The release requirements are in Section 7.

To leave the job running after closing a PowerShell or Codex session, start WSL as a detached Windows process. Store its process ID and output files in the job folder. The existing collection command resumes saved cells. Inspect the process before stopping it. Once it exits, run the status command and evaluator above.

```powershell
$job = 'training/data/exports/routerlm-release-inventory/local-full'
$runner = 'training/data/exports/routerlm-release-inventory/collector.mjs'
$nodeLinux = '/home/aero/.nvm/versions/node/v24.15.0/bin/node'
$jobLinux = '/mnt/c/Users/aditya/Documents/Codex/2026-11-28/router/training/data/exports/routerlm-release-inventory/local-full'
$runnerLinux = '/mnt/c/Users/aditya/Documents/Codex/2026-11-28/router/training/data/exports/routerlm-release-inventory/collector.mjs'
$stdout = Join-Path $job 'collector.stdout.log'
$stderr = Join-Path $job 'collector.stderr.log'
$task = Start-Process -FilePath wsl.exe -ArgumentList @('-d','Ubuntu','--exec',$nodeLinux,$runnerLinux,'run','--job',$jobLinux,'--all-shards','--worker','laptop','--max-cells','100000','--max-seconds','43200') -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
$task.Id | Set-Content -NoNewline (Join-Path $job 'collector.windows.pid')
Get-Process -Id $task.Id
```

## 6. Reproduce the experimental checkpoint

The existing caches contain the local study's measured scores, E5 embeddings, and required frozen panel. The fit replays those files without calling Ollama. A fresh generation run is optional.

```powershell
pnpm routerlm:public:data
pnpm routerlm:study:data
pnpm routerlm:study:fit
pnpm routerlm:preview:eval --replay
Get-FileHash 'training/data/exports/routerlm-local-study/checkpoint.json' -Algorithm SHA256
```

The prior checkpoint hash on the same inputs was `dd8e51eb317c82c5dba46fff72944f47a359f156428c8c57355492362c5e8b64`. The study's checkpoint and development comparison are under `training/data/exports/routerlm-local-study/`. [Local study results](routerlm-local-training-study.md)

For a fresh capture or ONNX verification, set up the Linux Python 3.12 packages. The ONNX wheels are available in this checkout's local cache. If a wheel is missing, use the relevant `download` command before the `install` commands. [Pinned exports and requirements](../training/towers/export/README.md)

```powershell
$pilotPythonPath = '/tmp/modelrouter-wave4-onnx-971ff762'
$wheelCache = 'training/data/exports/wave4-wheels'
$onnxReq = 'training/towers/export/requirements-linux-x86_64.txt'
$tokenizerReq = 'training/towers/pilot-tokenizers-linux-x86_64.txt'
wsl -d Ubuntu --exec python3 --version
# Download missing wheels once.
wsl -d Ubuntu --exec python3 -m pip --isolated --disable-pip-version-check download --index-url https://pypi.org/simple --require-hashes --only-binary=:all: --dest $wheelCache -r $onnxReq
wsl -d Ubuntu --exec python3 -m pip --isolated --disable-pip-version-check download --index-url https://pypi.org/simple --require-hashes --only-binary=:all: --no-deps --dest $wheelCache -r $tokenizerReq
# Install offline in Ubuntu.
wsl -d Ubuntu --exec python3 -m pip --isolated --disable-pip-version-check install --no-index --find-links $wheelCache --require-hashes --only-binary=:all: --target $pilotPythonPath -r $onnxReq
wsl -d Ubuntu --exec python3 -m pip --isolated --disable-pip-version-check install --no-index --find-links $wheelCache --require-hashes --only-binary=:all: --no-deps --target $pilotPythonPath -r $tokenizerReq
```

The E5 files under `training/data/exports/routerlm-pilot/e5/` are also cached on this laptop. The encoder and fitter check their hashes. The frozen eight-model panel checkpoint is a separate prerequisite. [Pinned E5 files](https://huggingface.co/intfloat/multilingual-e5-small/tree/614241f622f53c4eeff9890bdc4f31cfecc418b3/onnx) · [Rebuild the earlier panel](run-local-models.md#run-the-eight-model-local-panel)

```powershell
$e5Dir = 'training/data/exports/routerlm-pilot/e5'
$e5Source = 'https://huggingface.co/intfloat/multilingual-e5-small/resolve/614241f622f53c4eeff9890bdc4f31cfecc418b3/onnx'
New-Item -ItemType Directory -Path $e5Dir -Force | Out-Null
$e5Files = @{ 'model.onnx' = 'model_qint8_avx512_vnni.onnx'; 'tokenizer.json' = 'tokenizer.json' }
foreach ($file in $e5Files.GetEnumerator()) {
  $target = Join-Path $e5Dir $file.Key
  if (-not (Test-Path -LiteralPath $target)) {
    curl.exe -fsSL --max-time 300 --output "$target.part" "$e5Source/$($file.Value)"
    if ($LASTEXITCODE -ne 0) { throw "Could not fetch $($file.Value)" }
    Move-Item -LiteralPath "$target.part" -Destination $target
  }
}
```

```powershell
node --input-type=module -e 'import { build } from "esbuild"; await build({entryPoints:["training/towers/pilot.ts"],outfile:"training/data/exports/routerlm-local-study/study.mjs",bundle:true,platform:"node",format:"esm",target:"node22",external:["yaml"]})'
wsl -d Ubuntu --exec $pilotNode training/data/exports/routerlm-local-study/study.mjs study-capture
node --import tsx training/towers/pilot.ts study-embedding-input |
  wsl -d Ubuntu --exec env "PYTHONPATH=$pilotPythonPath" python3 -B training/towers/pilot-encode.py training/data/exports/routerlm-pilot/e5 |
  Set-Content -Encoding utf8 'training/data/exports/routerlm-local-study/embeddings.json'
pnpm routerlm:study:fit
Get-Content -Raw 'training/data/exports/routerlm-local-study/onnx-fixture.json' |
  wsl -d Ubuntu --exec env "PYTHONPATH=$pilotPythonPath" python3 -B training/towers/export/smoke.py --kind pilot training/data/exports/routerlm-local-study/head.onnx
```

## 7. Check release readiness and the project

```powershell
pnpm routerlm:w4-preflight
$env:NEXT_TELEMETRY_DISABLED = '1'
$env:NEXT_PUBLIC_USE_MOCKS = 'false'
$env:VITEST_MAX_WORKERS = '4'
pnpm verify
```

Preflight currently reports a blocked release. Eligibility needs at least 20,000 approved prompts with comparable scores across eight canonical builds, a frozen development design, and a passing comparison. The 32,888 inventory entries and the local diagnostic checkpoints have separate purposes. `pnpm verify` runs TypeScript, lint, tests, and the production build. [Release gate](../training/towers/README.md) · [Remaining milestones](routerlm-plan.md)
