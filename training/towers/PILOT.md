# Local RouterLM checkpoint pilot

The pilot trains a two-tower ranking head on measured responses from local Ollama builds. The query input combines embeddings from the frozen multilingual E5 Small checkpoint with versioned request features. The model input uses observed capability metadata. The head learns from deterministic pass/fail scores and within-prompt preferences when one model passes and another fails. Task, difficulty, and format heads have no auxiliary supervision in this pilot. [E5 Small model card](https://huggingface.co/intfloat/multilingual-e5-small) · [Training code](pilot-fit.ts)

The corpus has 60 first-party English text tasks across arithmetic, reasoning, formatting, extraction, classification, and instruction following. The predeclared split has 36 train, 12 development, and 12 test tasks, grouped by task family. Collection scores only train and development. The local model roster is Qwen3.5 2B, Qwen3.5 0.8B, and Granite 4 350M. Calls use Ollama on WSL2 loopback with cloud access disabled. The files record model digests and scalar outcomes. They omit generated answers. [Task definitions](pilot-tasks.ts) · [Qwen3.5 2B](https://huggingface.co/Qwen/Qwen3.5-2B) · [Qwen3.5 0.8B](https://huggingface.co/Qwen/Qwen3.5-0.8B) · [Granite 4 350M](https://ollama.com/library/granite4:350m)

## November 29, 2026 run

The run collected 144 scalar outcomes from 48 tasks with zero API spend. The optimizer used 108 train outcomes and 30 within-prompt preferences. The combined training loss fell from 0.951 to 0.201 over 60 epochs. Two fits on those same inputs wrote byte-identical checkpoints. The trained ONNX head passed CPU parity against TypeScript at batch sizes one and three, with a maximum absolute error of 0.000000159. [Checkpoint JSON](../data/exports/routerlm-pilot/checkpoint.json) · [Trained ONNX head](../data/exports/routerlm-pilot/head.onnx)

| Development policy | Exact passes |
| --- | ---: |
| Trained pilot | 1/12 |
| Seeded random | 1/12 |
| Best fixed model picked using train labels, Qwen3.5 2B | 2/12 |
| Best measured model for each prompt | 2/12 |

All observed development passes came from Qwen3.5 2B. The three-model pool offered no measurable headroom over that fixed choice on these tasks. The pilot's lower training loss did not transfer to better held-out routing. The next experiment needs a larger, more capable model pool and a development panel where different models pass different prompts. Then compare the same frozen encoder and fixed baselines before investing in encoder fine-tuning. The 12 pilot test prompts were unscored. [Evaluation JSON](../data/exports/routerlm-pilot/report.json)

## Reproduction

Use a Node 22 or later runtime inside WSL2 for collection. Keep Ollama bound to `127.0.0.1:11434` with the three model tags installed. The encoder uses the [pinned E5 revision](https://huggingface.co/intfloat/multilingual-e5-small/tree/614241f622f53c4eeff9890bdc4f31cfecc418b3/onnx). Save its `model_qint8_avx512_vnni.onnx` and `tokenizer.json` locally as `training/data/exports/routerlm-pilot/e5/model.onnx` and `tokenizer.json`. Both the encoder and fitter verify their publisher hashes.

For the existing cached inputs, `pnpm routerlm:pilot:fit` deterministically rebuilds the checkpoint and evaluation. For a fresh label capture and encoder run, use the following commands from the checkout root in PowerShell. `$pilotNode` is the full Linux path to the WSL2 Node executable. Use the pinned ONNX wheels in the [export setup](export/README.md) and install the [pinned tokenizer wheel](pilot-tokenizers-linux-x86_64.txt) with `--require-hashes --only-binary=:all: --no-deps` into the same local Python environment. `$pilotPythonPath` points to that environment's packages.

```powershell
node --input-type=module -e 'import { build } from "esbuild"; await build({entryPoints:["training/towers/pilot.ts"],outfile:"training/data/exports/routerlm-pilot/pilot.mjs",bundle:true,platform:"node",format:"esm",target:"node22",external:["yaml"]})'
wsl -d Ubuntu --exec $pilotNode training/data/exports/routerlm-pilot/pilot.mjs capture
node --import tsx training/towers/pilot.ts embedding-input |
  wsl -d Ubuntu --exec env "PYTHONPATH=$pilotPythonPath" python3 -B training/towers/pilot-encode.py training/data/exports/routerlm-pilot/e5 |
  Set-Content -Encoding utf8 training/data/exports/routerlm-pilot/embeddings.json
pnpm routerlm:pilot:fit
Get-Content -Raw training/data/exports/routerlm-pilot/onnx-fixture.json |
  wsl -d Ubuntu --exec env "PYTHONPATH=$pilotPythonPath" python3 -B training/towers/export/smoke.py --kind pilot training/data/exports/routerlm-pilot/head.onnx
```

The ONNX head accepts the E5/profile vector, model metadata, and the centered residual from the JSON checkpoint for each candidate. The pointwise sigmoid outputs are uncalibrated. The pilot evaluates a small local roster with exact scorers and six held-out development families. Release evaluation still needs a rights-cleared, broader panel, a practical effect threshold, a separate development comparison, and a locked release test. [Release preflight](README.md)
