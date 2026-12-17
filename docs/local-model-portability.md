# Local model portability

## Short answer

Do **not** copy LLM weights into the project repository. They are large runtime artifacts, not source code. Keep them outside Git and reproduce them by pulling the same Ollama model tag or, better, by recording and verifying its digest.

The project can run without local models. Static routing, the catalog browser, and routing explanations work without Ollama or provider API keys. Local models are optional for Playground prompt optimization, local inference, and RouterLM collection experiments.

## Recommended approach on a new computer

1. Install and start Ollama.
2. Pull the required model tags.
3. Record the installed tags and digests using `ollama list` and `/api/tags`.
4. Start ModelRouter and point its optional prompt optimizer to Ollama.

On a normal Ubuntu WSL installation:

```bash
ollama serve
ollama pull qwen3.5:2b
ollama list
curl -fsS http://127.0.0.1:11434/api/tags
```

For the current local evaluation panel, the runbook records these eight tags:

- `qwen3.5:2b`
- `qwen3.5:0.8b`
- `granite4:350m`
- `qwen3.5:4b-q4_K_M`
- `phi4-mini:3.8b`
- `ministral-3:3b`
- `qwen2.5-coder:7b`
- `mistral:7b-instruct-v0.3-q4_K_M`

Use [the end-to-end collection guide](routerlm-run-local-end-to-end.md) for the exact pinned digests, local service command, and collection workflow. Tags can change upstream. A digest is the reproducibility identity.

## Offline or bandwidth-limited transfer

Copying an Ollama store is reasonable only when downloading the weights again is impractical. Stop Ollama first. Copy the model store as one unit, including both the manifests and blobs, then start Ollama and validate every expected tag and digest. Do not copy only a single blob file.

For this WSL setup, the service was configured with:

```text
OLLAMA_MODELS=/home/aero/.local/share/modelrouter/inference/models
```

Standard Ollama locations differ by operating system and installation method. Use the actual `OLLAMA_MODELS` value when it is set. If it is not set, check the official Ollama documentation for the current platform location rather than guessing a path.

Two practical transfer choices are:

- Export and import the full Ubuntu WSL distribution when the target machine should reproduce the entire Linux environment. This also transfers unrelated packages and data, so it is the broad option.
- Archive only the configured model-store directory to an external drive, copy it to the same configured location on the new machine, then validate with `ollama list` and `/api/tags`.

Keep model licenses with the transfer and ensure the checkpoint terms allow it. Do not add model blobs, archives, or generated score files to Git.

## ModelRouter configuration

With Ollama listening only on loopback, add this to `.env.local` when using the Playground prompt optimizer:

```dotenv
PROMPT_OPTIMIZER_OLLAMA_URL=http://127.0.0.1:11434
```

Restart ModelRouter after changing environment values. Test the local runtime from Windows PowerShell:

```powershell
Invoke-RestMethod http://127.0.0.1:11434/api/version
```

The full service and WSL commands are in [Run local models](run-local-models.md).

## What must move with the project

| Item | Put in Git or copy with project | Notes |
| --- | --- | --- |
| Source, lockfile, catalog, docs | Yes | Required for repeatable application setup |
| `.env.local` | No | Recreate it. It can contain secrets |
| Ollama weights and blobs | No | Re-pull by digest or transfer separately |
| RouterLM score exports | Usually no | Keep as external experiment artifacts unless intentionally archived |
| Learned ranker artifact and manifest | Yes, only if intentionally released | It must keep its training manifest and evaluation evidence |

This separation keeps the repository small, prevents accidental secret or weight publication, and lets a new device choose the right local hardware variant.
