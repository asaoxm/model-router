# ModelRouter documentation

This directory contains the operating and design record for the local-first ModelRouter project.

## Start here

- **[Project report](report/README.md)** — the problem, the system, both studies, what failed and the limits. With a [one-page setup](report/setup.md) and a [demo script](report/demo.md).
- [Pick the right model and prompt for your task](pick-model-and-prompt.md) — the five-step workflow: shortlist, compare top 3, test prompts on examples, benchmark, cheap-first replay.
- [Project setup](../README.md) — install, configure, verify, and start the app on a new computer.
- [Static routing](static-routing.md) — the production-default deterministic router, its gates, policy, data, and trace.
- [Static-routing internals](static-routing-internals.md) — code-level pipeline, contracts, gates, ordering, traces, and executor behavior.
- [Local model portability](local-model-portability.md) — whether to copy Ollama files and how to reproduce them safely.
- [The guide on Home](guide.md) — from a rough idea to a ready prompt and a model, and what is kept.
- [Let friends use the guide](friends.md) — accounts, consent, saved tasks and the public address.
- [New models](new-models.md) — the daily check, what waits for your answer, and how new models get a first score.
- [Study 1: ask or reword?](ask-or-reword.md) — when a detail is missing, one question helps far more than rewording the draft. [Rules fixed in advance](study-plan.md).
- [Study 2: scoring a model on its release day](scoring-new-models.md) — how good the first guess is, and why it does not change the picks. [Rules fixed in advance](study-2-plan.md), and [earlier work](earlier-work-new-models.md).
- [Recommendation check](recommendation-check.md) — how the three model picks are tested, and what they still get wrong.
- [Does improving a prompt help?](prompt-test-set.md) — the test set for the prompt optimizer, scored by the final answer.
- [Missing details in everyday requests](everyday-gaps.md) — how often the optimizer asks for a forgotten date, place or reason.
- [When to ask about a programming request](asking-about-code.md) — how often the app now asks for a missing detail in code tasks, and how often needlessly.
- [Our own prompt model](prompt-model.md) — the fine-tuned Qwen3.5 4B: data, training, results and how to install it.
- [What can be published](publishing.md) — licences of the model and test sets, and what a new user misses without our model.
- [Use another PC's GPU through WSL2](remote-gpu-wsl2.md) — connect a second machine safely for bigger models or fine-tuning.
- [Local admin user CLI (`auth:create-user`)](auth-create-user.md) — local SQLite admin account creation and common pitfalls.
- [GitHub upload guide](github-upload.md) — safe first-push commands and the exact categories of files to include or exclude.
- [Project history](project-history.md) — the work completed during this project conversation and its current limits.

## Existing detailed runbooks

- [Local application runbook](run-local.md)
- [Local Ollama and RouterLM runbook](run-local-models.md)
- [End-to-end local collection](routerlm-run-local-end-to-end.md)
- [Portable score collection](routerlm-score-collection.md)
- [RouterLM plan and evidence gates](routerlm-plan.md)
- [Research method](research-method.md)
- [Model research report](../catalog/research/report.md)
- [Catalog report](../catalog/report.md)

The static router is the default production behavior. RouterLM artifacts are separate experimental and evaluation work. They do not replace the static router unless a policy explicitly opts into a supported learned strategy.
