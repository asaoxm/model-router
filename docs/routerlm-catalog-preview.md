# Local RouterLM catalog preview

This preview uses the installed Qwen3.5 4B model to interpret the request and rank a short list drawn from the full ModelRouter catalog. It is an offline experiment that can recommend hosted models. The catalog and routing gates determine which models are eligible.

## Implementation plan

- Reuse the existing pure request assessment and endpoint gates for modality, tools, JSON output, context, lifecycle, privacy, and provider preferences. Build a bounded, deduplicated shortlist for the local LLM. Report eligibility and setup separately, including known native API paths.
- Ask local Ollama for a typed assessment and a ranked list of supplied model IDs. Report whether research, planning, or decomposition is recommended. Preserve request constraints when validating the result. Add deterministic fallback and distinguish it in the output.
- Include the verified GPT-6.2 Astra offer as a frontier reference for demanding requests when its capabilities fit. Document what the provider supports and which features depend on its Responses API. [OpenAI model documentation](https://developers.openai.com/api/docs/models/gpt-6.2-astra)
- Expose the preview through a local CLI. Verify greetings, complex work with current research, media requirements, credentials, ineligible model IDs, and the zero-key path. Keep this work outside the serving router while the release gate is open.
- Discover the eight audited Ollama builds through the loopback model inventory. Match each tag and manifest digest before adding a temporary local offer. Show its exact runnable tag in the zero-key shortlist. Verify the normal catalog and gateway paths independently.

## Run locally

Start the existing Ollama service with the pinned Qwen3.5 4B build. Run the preview from the project root. [Local Ollama commands and model roster](run-local-models.md)

```powershell
pnpm routerlm:preview "How are you?"
pnpm routerlm:preview "Plan a very complex TypeScript migration. Research the latest official API changes, compare alternatives, and validate tests and rollback stages."
```

Use a JSON request to describe multimodal or structured work. The example reports a model fit from input metadata. Actual media is evaluated by the model you later send it to.

```powershell
@'
{"prompt":"Compare the video with the screenshot and return the findings as JSON.","inputModalities":["video","image"],"response_format":{"type":"json_schema"}}
'@ | pnpm routerlm:preview --json
```

The preview also reads a plain-text prompt via stdin, or a text or JSON request via `--file`. Use stdin or a file for private prompts to keep them out of the terminal command line. `--no-llm` runs the deterministic preview without contacting Ollama. `--no-local` hides Ollama target choices and still verifies the planner build before using it.

When Ollama runs in Ubuntu, launch the preview from PowerShell with the WSL2 command. It finds Node.js 22 or later in Ubuntu and forwards text, JSON stdin, and `--file` inputs. Set `ROUTERLM_WSL_DISTRO` for a different distribution or `ROUTERLM_WSL_NODE` to an absolute Linux Node path.

```powershell
pnpm routerlm:preview:wsl "Compare the latest official API changes and plan a complex migration."
pnpm routerlm:preview:wsl --json --file .\request.json
```

## Read the result

- `assessment` explains complexity and whether research, planning, and decomposition would help. Research is advice. The preview performs no search. When splitting is useful, it lists work stages.
- `overall` contains up to three eligible catalog models, including hosted ones. The catalog filters the full pool and Qwen reranks a supplied shortlist of up to ten IDs. The assessment and reranking are experimental.
- `available` contains up to three eligible options from installed Ollama builds and hosted gateway offers with a configured credential. A local option has `setup: "local-installed"` and the exact Ollama `localTag`, usable directly in Ollama. A hosted credential check verifies that the environment variable is set. Native provider API options are labeled separately.
- `frontierReference` can include GPT-6.2 Astra for especially demanding code, math, or reasoning when its active OpenAI offer fits. It accepts text and images on the catalog’s Chat Completions offer. OpenAI documents built-in search on the Responses API. Requests for direct video need another model and API path. [OpenAI model documentation](https://developers.openai.com/api/docs/models/gpt-6.2-astra)
- `planner.source` reports `ollama` for a usable Qwen result or `catalog` for deterministic assessment and ranking. Greetings use the catalog directly. Missing or invalid local inference also returns catalog advice.

The preview uses the fixed loopback Ollama server for model discovery and local inference. The installed roster and planner match the audited model tags and digests. Ollama runtime context settings and hardware determine how much of an installed model's advertised context can be used. Candidate IDs and a bounded, redacted text excerpt go to the planner. Attachment URLs and bytes are outside the planner input. Catalog prices are estimates. Where an offer lists zero for a model with published paid rates, the preview marks the cost as unknown and leaves the offer out when a price cap is specified. [Ollama model inventory API](https://docs.ollama.com/api/tags)

## Local smoke checks

- A greeting returned three installed suggestions in the zero-key list with research, planning, and decomposition all set to false.
- A difficult TypeScript migration examined 1,837 catalog models and eight installed builds. It found 1,527 eligible models and ran the local Qwen reranker. Qwen returned a four-stage work plan and recommended research, planning, and decomposition. The result included runnable Ollama tags and surfaced GPT-6.2 Astra as a credential-required frontier option.
- A video and image comparison with JSON output produced three audited native Gemini suggestions. Qwen recommended planning and left research and decomposition off for that example.

The WSL2 process verified all eight local builds. The Windows process saw zero in the same environment. Use the WSL2 invocation above if the Windows preview reports zero while Ubuntu Ollama is running.

The local planning run checks feature behavior. Comparative score benchmarks still determine whether a learned ranker is ready for normal serving.

## Reranker evaluation design

Use 24 previously scored development prompts from the local study, eight per source, selected by a fixed hash seed with one prompt per family. Give the catalog baseline and Qwen reranker the same eight digest-pinned Ollama builds and request budgets. Join their picks to the existing scores. Compare first-choice passes, whether any of the first three choices passed, the fixed ranking selected on training, and the oracle over both the supplied shortlist and all eight models. Retain fallback rows, record planner time, and replay the comparison offline. This evaluation uses the existing development set and supplies diagnostic evidence. [Local score study](routerlm-local-training-study.md)

## Reranker results

| Policy | First choice passed | A top-three choice passed |
| --- | ---: | ---: |
| Catalog ranking | 9 / 24 | 18 / 24 |
| Qwen reranker | 12 / 24 | 17 / 24 |
| Fixed ranking led by Qwen3.5 4B | 15 / 24 | 17 / 24 |

The local planner returned usable choices for all 24 prompts. Compared with the catalog, Qwen gained three first-choice passes and lost one passing shortlist. The paired first-choice gain was 12.5 percentage points, with a 95% interval of 0 to 29.2 points and exact McNemar `p = 0.25`. The sample shows no clear first-choice difference. The fixed ranking had the highest observed first-choice pass count.

The candidates supplied to Qwen included a passing model for 18 prompts. The oracle over all eight models passed 20. Local planning took 7.1 seconds at the median and 15.2 seconds at p95 on this run. These measurements cover the planner only. The diagnostic reused the original model answers and scores. [Evaluation report](../training/data/exports/routerlm-catalog-preview/diagnostic-report.json)

`pnpm routerlm:preview:eval --replay` reproduces the report byte-for-byte from the saved choices and score shards. To collect fresh choices, run `pnpm routerlm:preview:eval` in the same environment as Ollama with the eight local study builds present.
