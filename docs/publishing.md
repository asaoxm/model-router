# What can be published, and under which licence

Checked on 31 December 2026 at each publisher's own page. This is a careful reading, not legal advice. **Nothing new has been published.** That is the owner's decision.

**Short answer:** the prompt model can be published with credits. Most test sets can too. One should be shared only as the script that builds it.

## Our prompt model

`router-prompt:4b-v1` is Qwen3.5 4B, trained further on lessons from three sources:

| Used | Licence | What it asks for |
|---|---|---|
| [Qwen3.5 4B](https://huggingface.co/Qwen/Qwen3.5-4B) | Apache 2.0 | Include the licence, say that the model was changed |
| [GSM8K](https://huggingface.co/datasets/openai/gsm8k), training half | MIT | Keep the copyright and licence text when sharing the data |
| [MBPP](https://huggingface.co/datasets/google-research-datasets/mbpp) | CC BY 4.0 | Credit Google Research, link the licence, say what was changed |
| [OpenAssistant oasst2](https://huggingface.co/datasets/OpenAssistant/oasst2) | Apache 2.0 | As above |

Apache 2.0 fits the model itself. Some of the lessons' questions were written by the untrained Qwen model. No text from users of this app was used.

**Why it matters:** without this model, a new user of the app gets far fewer questions. See [below](#what-a-new-user-gets-without-our-model).

**Ready to upload.** The folder `/mnt/d/router-data/publish/router-prompt-4b-v1/` holds the model, its description page, licence, credits, install file, instructions and a small example. Its sources are in
`training/publish/`, and one command builds it again and checks that the model file is the tested one:

```bash
npx tsx training/towers/publish-prompt-model.ts /mnt/d/router-data/publish/router-prompt-4b-v1
```

## Test sets

| Set | Built from | Publish? |
|---|---|---|
| Maths with a missing fact (`prompt-gap-set.ts`) | GSM8K test half, MIT | Yes, with the MIT notice |
| Programming with a missing detail (`ask-study-gaps.jsonl`, `ask-code-final.json`) | Sanitized MBPP, CC BY 4.0 | Yes, with credit and a note of the changes. Small pieces are already in this repository |
| Everyday requests, suggestion cases, vague drafts | Written for this project, mostly by Claude | Yes |
| Scores of new models (`study-2-look-back.json`) | [Epoch AI](https://epoch.ai/benchmarks/use-this-data), Creative Commons Attribution | Yes, with credit |
| 40 everyday requests for people to judge | [IN3](https://huggingface.co/datasets/hbx/IN3), Apache 2.0 | Yes, with the licence |
| Prompt test set (`prompt-set-data.ts`) | Microsoft's [Lost in Conversation](https://huggingface.co/datasets/microsoft/lost_in_conversation), CDLA Permissive 2.0 | **Share the script, not the data.** Some of its programming tasks come from LiveCodeBench, whose page says only "cc" |
| Agent transcripts, and any text saved by people | Published runs, people | **No** |

## Two things to settle in this repository

1. **Its licence: settled.** Apache 2.0, the owner's choice on 31 December 2026: see `LICENSE`, and `NOTICE` for credits. It says that contributions come under the same licence. Each contributor still owns
   what they wrote, unless they agree otherwise in writing.
2. **It holds a raw copy of the SWE-bench leaderboard** in `catalog/research/raw/`, from the first commit. We found no clear open licence for it, and our own notes say "metric + link only". The file is needed to
   rebuild the research data offline, so it was not removed. The other two raw files are fine: models.dev is MIT and Aider is Apache 2.0.

## OpenRouter

Their [terms](https://openrouter.ai/terms) (section 7, updated 31 August 2026) forbid copying information from their site with scripts, and using the service for "otherwise developing a competing service". Our reading:

| | |
|---|---|
| Name them, link to them, say that a model is available there | Fine. Their [brand page](https://openrouter.ai/brand) offers official logos, to be used unchanged |
| Show their models and prices | Fine through models.dev (MIT), which lists 384 of them |
| Read their list with our daily check, and keep a raw copy | **Not allowed without their permission.** Stopped on 31 December 2026 ([decision 0058](decisions/0058-no-openrouter-list.md)) |
| Let users connect their own key | Their normal use. Never resell access |

Without their list, the daily check finds 1,345 models instead of 1,350.

## What a new user gets without our model

Measured on 31 December 2026 with a second Ollama that held only the two models from the [setup page](report/setup.md). Development drafts, run once.

| How often the app asks | Should it? | With our model | Without it |
|---|---|---:|---:|
| Everyday request, detail missing | Yes | **30 of 32** | **3 of 32** |
| Everyday request, nothing needed missing | No | 1 of 64 | 1 of 64 |
| Programming draft, detail missing | Yes | 33 of 62 | 34 of 62 |
| The same drafts, complete | No | 1 of 62 | 3 of 62 |
| Ordinary coding requests | No | 2 of 31 | 0 of 31 |

- **Programming help hardly depends on our model.** That check always uses the standard Qwen3.5 4B.
- **Everyday help does.** The check for those details [works only with the trained model](everyday-gaps.md#what-was-tried): the standard ones asked needlessly or stopped asking.
- The "with" column comes from the earlier tests of [everyday](everyday-gaps.md) and [programming](asking-about-code.md) drafts. It was not run again.

## Next

1. The owner makes a free Hugging Face account and a model page named `router-prompt-4b-v1-GGUF`, then uploads the files of the folder.
2. After the upload, `training/publish/github-readme-section.md` goes into the project README with the real account name, and the [setup page](report/setup.md) gets the same steps.
3. Install once from the public page, to check that the download works for someone else.
