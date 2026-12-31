---
license: apache-2.0
base_model: Qwen/Qwen3.5-4B
base_model_relation: quantized
language:
- en
pipeline_tag: text-generation
datasets:
- openai/gsm8k
- google-research-datasets/mbpp
- OpenAssistant/oasst2
tags:
- gguf
- ollama
- prompt-rewriting
- clarifying-questions
---

# Router Prompt 4B v1

A small local model that helps with **draft prompts**. It does two things:

1. **Finds a missing detail** and asks one short question about it.
2. **Tidies a messy draft** without losing facts.

It is Qwen3.5 4B, trained further with QLoRA for [ModelRouter](https://github.com/asaoxm/model-router), an independent student project. It does not answer prompts, and it is not a general chat model.

> Draft: "Write a text to my team telling them the new time for Friday's standup."
> Question: "What is the new time for Friday's standup?"

## Install in Ollama

Needs about 3 GB of disk space. A graphics card with 4 GB or more is best. Download `router-prompt-4b-v1-Q4_K_M.gguf` and `Modelfile` into one folder, then run there:

```bash
ollama create router-prompt:4b-v1 -f Modelfile
```

Keep this name: ModelRouter finds the model by it. **Don't use `ollama run hf.co/...`**. That skips the `Modelfile`, which holds the chat format and the settings.

## Use it on its own

It was trained on fixed instructions and JSON answers. They are in `prompts.json`, and `example.py` shows them at work (Python only, no packages):

```bash
python example.py "Write a text to my team telling them the new time for Friday's standup."
```

**Tidy an everyday draft first, then look for a missing detail.** On messy drafts the model asks needlessly far more often. Other instructions will work less well. Check a rewrite before using it. ModelRouter rejects one in code if it loses a number, a name or a limit; this model alone has no such check.

## Results

Every answer came from 4-bit models on a laptop. "Standard" is Qwen3.5 4B without our training, with the same instructions unless noted.

| Test | Standard | This model |
|---|---:|---:|
| Rewrites rejected for losing something (142 messy drafts, final test) | 34 | **7** |
| Words of the request missing from a kept rewrite | 20% | **1%** |
| Missing maths facts asked about (120 drafts, development) | 79 | 88 |
| Needless questions on the complete versions (120) | 7 | 2 |
| **Right final answers** after its help (final test, drafts with a gap) | 42% | 40% |

So it is a **much safer editor** and **at best slightly better at spotting gaps**. It did not clearly lead to more right answers.

Inside ModelRouter, with one more check, it asked about 31 of 32 missing details in everyday requests, and needlessly on 2 of 64 (final test, requests written by an AI assistant). Those drafts were tidy. With typos and small talk, it asked about 30 of 32, and needlessly on 3 of 32. That check does not work with the standard model.

[All results, and two later versions that failed](https://github.com/asaoxm/model-router/blob/main/docs/prompt-model.md)

## Limits

- English only, and one gap at a time.
- It learned gaps from maths problems. It can miss one, or ask about the wrong thing: about 18 of 25 questions read by hand were right.
- Its rewrites mostly copy. It won't add ideas or structure.
- The tests are small and mostly made from public data. It has not been tested with outside users.
- It can make mistakes like any language model. Don't rely on it where an error could harm someone.

## Training

| | |
|---|---|
| Lessons | 20,325: 4,168 that should ask, 8,027 complete ones, 8,130 rewrites |
| Made from | GSM8K training half (MIT), MBPP (CC BY 4.0), OpenAssistant oasst2 (Apache 2.0) |
| How | Rules added small talk and typos and took out one needed sentence. The untrained Qwen3.5 4B wrote the questions |
| Method | QLoRA, rank 16, one pass, 1,271 steps |
| File | GGUF, Q4_K_M, 2.7 GB |

No text from users of ModelRouter was used. Near copies of the test tasks were removed from the lessons.

## Licence and credits

[Apache 2.0](LICENSE), like the base model. **Changed from the original:** the weights were trained further and stored in 4 bits. Credits for the model and data are in [NOTICE](NOTICE).
