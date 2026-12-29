# Our own prompt model: Qwen3.5 4B, fine-tuned

Date: 2026-12-29. Model name in Ollama: `router-prompt:4b-v1`. Status: **the default for Optimize prompt** when installed, until version 2.

**Short answer: it is a much safer editor, and at best slightly better at spotting gaps.** It keeps almost every fact in a rewrite. On the prompt test set it
asked about as many missing facts as the untrained model, and on a second, larger test it did a little better. Neither gave clearly more right answers.

## What it was trained to do

The [prompt test set](prompt-test-set.md) showed two weak spots, so there are two lessons:

1. **Find the missing fact.** Try to solve the draft, name the value that is not there, and ask one question about it.
2. **Rewrite without losing anything.** Remove small talk and typos, keep every fact.

It uses the optimizer's own instructions and answer formats, so it can replace the stock model without other changes.

## Training data

| Source | Licence | Used for |
|---|---|---|
| GSM8K, training half | MIT | Maths drafts, with and without a needed fact |
| MBPP | CC BY 4.0 | Programming drafts that are complete |
| OpenAssistant (oasst2) | Apache 2.0 | Everyday requests to rewrite |

- 18,971 drafts were made by rules: small talk, typos and shuffled order, with other phrases than the test set uses. Near copies of test tasks were removed.
- To make a gap, one sentence that the worked solution needs was taken out.
- Untrained Qwen solved each incomplete problem three times. If all three agreed on a number, the gap was dropped, because nobody could notice it.
- This left 20,325 lessons: 4,168 that should ask, 8,027 complete ones that should not, and 8,130 rewrites. About 5% of the problems were held out, and none
  is in both parts.

## Training

QLoRA (4-bit, rank 16), one pass, 1,271 steps, 2 hours 5 minutes, 8.8 GB of GPU memory.

| Step | 200 | 400 | 600 | 800 | 1,000 | 1,271 |
|---|---:|---:|---:|---:|---:|---:|
| Error on held-out examples | 0.274 | 0.241 | 0.214 | 0.208 | 0.203 | 0.202 |

It had levelled off, so more passes over the same data are unlikely to help much.

## Results

All on the laptop, with 4-bit models. "Stock" is Qwen3.5 4B with the same optimizer. Stock Qwen has a repetition penalty of 1.5 in its Ollama settings, which
can stop it from copying text exactly. The "no penalty" column removes it, so that training does not get credit for a setting.

### Rewrites of the 166 messy development drafts

| | Stock | Stock, no penalty | Trained |
|---|---:|---:|---:|
| Rewrites the guard threw away | 48 | 46 | **6** |
| Words of the request missing from a kept rewrite, on average | 22% | 21% | **1%** |
| Kept rewrites with small talk left in | 25 of 105 | 27 of 104 | **2 of 151** |
| Needless questions | 13 | 16 | 9 |
| Right final answers | 80% | 77% | 79% |

Missing words include harmless rewording, so 22% does not mean that 22% of the facts were lost. The trained model mostly copies, which is the point.

### Missing facts

| Drafts | Stock | Trained | |
|---|---:|---:|---|
| Development maths gaps, questions asked | 29 of 52 | 24 of 52 | |
| Development maths gaps, right answers | 52% | 42% | No penalty: 44% |
| The gap step alone, development gaps | 26 of 52 | 25 of 52 | No clear difference |
| The gap step alone, held-out training-style gaps | 78 of 100 | **92 of 100** | 15 won, 1 lost, p under 0.001 |
| The gap step alone, held-out complete drafts (needless) | 6 of 100 | 5 of 100 | |
| Vague drafts ("fix this file") | 19 of 24 | **24 of 24** | 0 needless in 24 for both |

The stock figure for vague drafts is the 2B editor that the optimizer uses today.

### Final check

The unused half of the test set was run once, after the choice to adopt the model. It agrees with the development results.

| | Stock | Trained |
|---|---:|---:|
| Rewrites the guard threw away (142 messy drafts) | 34 | **7** (p under 0.001) |
| Words of the request missing from a kept rewrite, on average | 20% | **1%** |
| Kept rewrites with small talk left in | 19 of 95 | **2 of 130** |
| Needless questions (142 complete drafts) | 13 | 5 |
| Right answers on messy drafts | 73% | 73% |
| Maths gaps, questions asked | 28 of 47 | 29 of 47 |
| Maths gaps, right answers | 53% | 57% |
| Tool-call gaps, right answers | 26% | 15% |
| All gaps, right answers | 42% | 40% (8 won by stock, 6 by trained, p 0.79) |

As before, right answers after a question assume that the user then supplies the missing fact, even if the question missed it.

## Why it did not ask more on the test set

- **Some of those gaps cannot be noticed.** For 9 of the 52, stock Qwen reached the same number three times out of three, as in the training filter. Neither
  model asked about any of them. On the other 43, the trained model asked about 25 and the stock model about 26.
- **On the rest it computes a confident wrong total.** For ice cream with no price, it worked backwards from another number and wrote "Result: 11". The complete
  lessons all end in "Result:", so it learned to always reach one.
- **The held-out result is flattering.** Those gaps were made in the same way as the training gaps, and the ones that nobody could notice were removed.
- A question is not always the right one. In 25 held-out questions read by hand, about 18 asked for the missing fact.

## Limits

- The final-check half has now been used. Version 2 needs new tasks for a clean check; the second test below provides them for gaps.
- English only. Gaps were trained on maths alone.
- The new model was not trained to repair prompts from failed answers. There it made 3 of 6 usable fixes, which passes the optimizer gate.
- The answering model is one small local model.

## Version 2: ready to train

Prepared on 2026-12-29, not trained yet. It needs a computer with a GPU for about 2 to 3 hours.

- **One change: quote first, solve second.** Version 1 starts calculating and rarely stops. Version 2 first lists every value that the result needs, each with
  the words of the draft that state it. A value with no words is written as "not stated". Example:

  ```
  - "josh gets together with 7 freinds"
  - the total amount of money in the pot: not stated
  Not all stated.
  ```
- **The quotes come from the data, not from a model.** They are found by matching the worked solution's numbers to the draft. A problem with a value that cannot be
  traced is left out: 5,539 of 7,473 complete and 4,217 of 5,386 incomplete maths drafts remain.
- **The quotes can be checked in code.** They are copied exactly, so a made-up quote can be spotted without another model call.
- Only the maths lessons change, so a difference in results comes from this idea. Gaps outside maths come later.

A **second test** measures this skill alone: 120 development and 120 final maths problems, each with a complete and an incomplete messy draft. They come
from GSM8K test questions (MIT) that the first test set does not use.

Results on its development half (120 complete and 120 incomplete drafts):

| | Asked, value missing | Asked, nothing missing | Right decisions of 240 |
|---|---:|---:|---:|
| Stock | 79 | 7 | 192 |
| **Version 1** | **88** | **2** | **206** |
| Stock with the version 2 instructions, untrained | 78 | 13 | 185 |

- Version 1 made 14 more right decisions than stock (22 won, 8 lost, p 0.016). Neither column is clear alone (p 0.09 and 0.13), so this is a modest gain.
- The version 2 instructions do nothing for an untrained model. Whether training on them helps is what version 2 will show.
- In 20 questions of each read by hand, about 15 of version 1 and 13 of stock asked for the missing fact.
- 32 of 120 gaps are still missed. That is the number for version 2 to beat.

```bash
curl -L -o /mnt/d/router-data/gsm8k-test/test.jsonl https://raw.githubusercontent.com/openai/grade-school-math/master/grade_school_math/data/test.jsonl
npx tsx training/towers/prompt-gap-set.ts build                       # the second test
npx tsx training/towers/prompt-train-data.ts                          # lessons with quotes
# copy examples.jsonl, systems.json, questions.jsonl and prompt-train.py to the PC, then there:
python prompt-train.py model/Qwen3.5-4B data runs/ask-keep-v2 --plan
# convert as below, then on the laptop:
npx tsx training/towers/prompt-gap-set.ts run dev router-prompt:4b-v2 plan
```

## Files and use

The model (2.7 GB) and the training result (130 MB) are kept outside the repository, in `/mnt/d/router-data/ask-keep-v1/`. Model checksum (SHA-256):
`3dc3f478f72f73c75263b5a851bda7848dfc6c824102562d3fecfac7945af357`.

```bash
ollama create router-prompt:4b-v1 -f training/ollama/router-prompt.Modelfile
```

**Optimize prompt** then uses it by default ([decision 0051](decisions/0051-trained-prompt-editor-default.md)). To keep models on the D drive, set
`OLLAMA_MODELS=/mnt/d/ollama-models` for the Ollama service.

## Reproduce

Data on the laptop, training on a computer with a GPU ([setup guide](remote-gpu-wsl2.md)):

```bash
npx tsx training/towers/prompt-train-data.ts            # builds examples.jsonl and systems.json
python prompt-train-questions.py ...                    # vllm environment: drops gaps nobody could notice, writes the questions
python prompt-train.py model/Qwen3.5-4B data runs/ask-keep-v1
python prompt-train-merge.py model/Qwen3.5-4B runs/ask-keep-v1/adapter merged/ask-keep-v1
python llama.cpp/convert_hf_to_gguf.py merged/ask-keep-v1 --outtype bf16 --outfile ask-keep-v1-bf16.gguf
llama.cpp/build/bin/llama-quantize ask-keep-v1-bf16.gguf ask-keep-v1-Q4_K_M.gguf Q4_K_M
```

llama.cpp was at commit 333ab2e26dcde7a169f85dade54aa1de3845265d. The comparison, back on the laptop:

```bash
export OLLAMA_ORIGIN=http://127.0.0.1:11435; T=router-prompt:4b-v1
FACT_MODEL=$T npx tsx training/towers/prompt-set-run.ts rewrite dev $T
npx tsx training/towers/prompt-set-run.ts answer dev qwen3.5:4b-q4_K_M $T/{loose,messy,missing}
npx tsx training/towers/prompt-set-run.ts report dev
PROMPT_OPTIMIZER_OLLAMA_URL=$OLLAMA_ORIGIN npx tsx scripts/eval-optimizer.ts --live --gate --editor=$T --fact=$T
```
