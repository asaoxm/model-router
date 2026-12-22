# RouterLM route-or-rewrite pilot

Does rewriting a prompt with the project's optimizer change which local model is best for it? This pilot reuses the 216 prompts and eight Ollama builds of the [local training study](routerlm-local-training-study.md). It rewrites every prompt, answers both the original prompts and the rewrites, and compares the best model per prompt.

## Design

- **Prompts:** the study's 144 training and 72 held-out prompts from GSM8K, BANKING77 and SQuAD.
- **Rewrite:** the project's prompt optimizer (`createOllamaPromptOptimizer`, Qwen3.5 2B editor, default "clearer" style, its own guards). A clarifying question leaves the prompt as written, since no user is present to answer it.
- **Answers:** the same eight builds, verified by registry digest, with the study's decode settings (temperature 0, `num_ctx` 1024, 160 tokens, seed 20261129).
- **Control:** today's runtime is Ollama 0.40.22; the study used 0.40.18. Every original prompt was answered again, so rewrite effects are measured against same-day control answers, not against the older scores.
- **Router:** the study's new E5 head, ranking from the saved original-prompt embeddings. Rewritten prompts keep the model chosen for the original prompt (route, then rewrite). Re-embedding the rewrites needs the pinned ONNX and tokenizer wheels, which this machine does not have.
- A rewrite identical to its original reuses the control answer, because decoding is deterministic.

## Results on December 22, 2026

The optimizer changed 45 of 216 prompts: 30 of 72 GSM8K, 8 of 72 BANKING77 and 7 of 72 SQuAD. It asked a clarifying question on 5 and fell back to its basic edit on 11 after its own checks rejected the draft. No GSM8K rewrite added the expected answer. Most edits were cosmetic: joining a line break, removing a doubled word, or fixing a chemical formula split across lines.

Held-out prompts (72):

| Measure | Study scores | Control (today) | Rewrite |
| --- | ---: | ---: | ---: |
| E5 head, first choice | 46 | 47 | 47 |
| Observed oracle | 59 | 59 | 58 |
| Fixed Qwen3.5 4B | 49 | 49 | 49 |

- **Best model per prompt:** with ties broken by the training ranking, the best model changed on 1 of 72 held-out prompts and 4 of 216 overall. The set of passing models changed on 3 held-out prompts and 9 overall.
- **Router:** the head's pick passed on the same 47 held-out prompts before and after rewriting. Over all 216 prompts it lost 2 and gained none (McNemar exact p = 0.5).
- **Oracle:** answering both versions and keeping any pass ("route or rewrite") reached 59 of 72 held-out prompts, the same as the original oracle, and 163 of 216 overall, one more than 162.
- **Per model:** no build gained or lost more than 2 prompts over 216.
- **Runtime drift:** today's control matched the study on 1,720 of 1,728 scores. Those 8 differences, 7 of them on SQuAD and BANKING77 prompts the optimizer left unchanged, are about as many as the 10 scores the rewrites changed.

The rewrite does not move the router toward the oracle. The 13-point gap between the head (46) and the oracle (59) is about choosing models, not about prompt wording.

## Meaning drift

One held-out rewrite changed the task. GSM8K test 781 says that "two of the pizzas cost 30 dollars"; the rewrite says "30 dollars each", which changes the answer from 17 to 2. The only model that solved it then failed. The optimizer's guards check dropped numbers, quotes and constraints, but not added quantifiers such as "each". Another rewrite helped: GSM8K test 663 dropped a dangling "some to District B" and gained two passing models.

## Cost

Rewriting took 13 minutes for 216 prompts. Generation took 16 minutes for 3,456 answer slots (1,728 control and 1,728 rewrite, of which 1,368 reused the control answer). Both ran with models loaded from a Windows drive under WSL2, which is slower than the Linux disk.

## Replay

Raw rewrites, answers and the report stay in the ignored `training/data/exports/routerlm-route-or-rewrite/` directory. With the eight builds on a loopback Ollama:

```bash
OLLAMA_ORIGIN=http://127.0.0.1:11435 OLLAMA_MODELS=/mnt/d/ollama-models pnpm exec tsx training/towers/route-or-rewrite.ts rewrite
OLLAMA_ORIGIN=http://127.0.0.1:11435 OLLAMA_MODELS=/mnt/d/ollama-models pnpm exec tsx training/towers/route-or-rewrite.ts answer
pnpm exec tsx training/towers/route-or-rewrite.ts compare
```

Each step resumes from its saved files. `OLLAMA_MODELS` lets the build check find the registry digest the study recorded, which Ollama stores as a manifest layer.
