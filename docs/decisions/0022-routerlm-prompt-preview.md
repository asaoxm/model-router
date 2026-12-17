# 0022 — RouterLM prompt preview

The Playground opens an opt-in rewrite preview for the current text draft. The local Node runtime can use Qwen3.5‑2B through Ollama's structured chat endpoint. It sends draft text and declared request requirements to a loopback-only origin, with thinking disabled, a bounded context, and no tools. A deterministic editor handles greetings, short ambiguous requests, long drafts, missing Ollama, and rejected proposals.

`POST /admin/api/routing/optimize` uses the existing Admin API authentication boundary. It calls the existing `/admin/api/routing/recommend` handler in-process for the original and suggested draft. Static ranking, policy, and catalog gates remain the source of both recommendations. The optimizer result is transient and marked no-store. Applying a suggestion edits the composer and takes effect on the next explicit Send.

The local model tag is `qwen3.5:2b`. `PROMPT_OPTIMIZER_OLLAMA_URL` optionally sets a loopback HTTP origin and defaults to `http://127.0.0.1:11434`. Workers and the MSW demo can return a basic preview without a model call. [Ollama structured output](https://docs.ollama.com/capabilities/structured-outputs) · [Qwen model license](https://huggingface.co/Qwen/Qwen3.5-2B)

The local Wave 2 test used a user-space Ollama 0.40.18 install in Ubuntu WSL2. It saw the RTX 4070 Laptop GPU, and Ollama reported about 2.2 GiB of GPU placement for the model with a 4,096-token context. The service is bound to loopback with Ollama cloud disabled. If needed, restart this task's WSL installation from PowerShell with the following command and leave its terminal open.

```powershell
wsl.exe -d Ubuntu --exec sh -lc 'base="$HOME/.local/share/modelrouter/inference"; OLLAMA_HOST=127.0.0.1:11434 OLLAMA_MODELS="$base/models" OLLAMA_NO_CLOUD=1 "$base/ollama-v0.40.18/bin/ollama" serve'
```
