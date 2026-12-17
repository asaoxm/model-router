# Pick the right model and prompt for your task

This guide is a five-step workflow. Each step uses your own prompts and
examples, and each result says how strong the evidence is. Steps 1–3 take
minutes. Steps 4–5 run a paired benchmark under a spending limit you set.

Local Ollama models cost nothing. They are a good place to try the whole flow
before spending money.

## 1. Get a shortlist: Routing › Test routing

Describe the task, or paste a typical prompt. The recommendation ranks ready
models and labels each one with its evidence:

| Label | Means |
| --- | --- |
| **Your picks** | Your Compare top 3 picks moved this model (step 2). |
| **Measured** | Benchmark scores for this kind of task back the ranking. |
| **Estimated** | Catalog data only: size, price, context and capabilities. |

Treat "Estimated" as a starting point, not a result.

## 2. Compare top 3 and pick the best answer: Playground

Write the prompt and choose **Compare top 3**. The shortlist answers side by
side. The provider is pinned and there are no fallbacks, so you see exactly the
model that was named. Choose **Best answer** on the reply you prefer.

Picks are saved on the server, grouped by task type such as Coding or Writing.
After at least 3 comparisons for a task type, a model you keep picking moves up
the ranking for that type. The **Your picks** card on the Routing page shows
each model's win count and its likely win rate.

## 3. Tighten the prompt: Playground › More › Test prompt on examples

Use this when the right model gives the right content in the wrong shape, or
gets it right only sometimes.

1. Choose one specific model.
2. Write 2–4 versions of the prompt. Put `{{input}}` where each example goes.
3. Add examples, one per line: `input => expected answer`. You can add up to 10.
4. Choose a pass rule: contains, exact (ignores case, punctuation and accents),
   pattern, or an AI grader. Use the grader for free-text answers that no rule
   can check. The expected answer becomes its reference: a model answer, or what
   a good one must say. Pick a grader that is not the model you test, and read
   its reasons under **Show answers**; a small grader makes mistakes.
5. Set a spending limit. It is required, and the test stops when it is reached.

Each version shows its pass count and a likely range. A version is called
**clearly better** only when an exact paired test says so after correcting for
the number of versions. Otherwise the result reads "no clear difference". With
few examples, that is the usual result. It means you should add examples, not
that the versions are equal.

To clean up a rough draft first, use **Optimize prompt**. The editor asks a clarifying question
when the draft cannot be answered as written. It does not invent details. See
[optimizer-vague-eval.md](optimizer-vague-eval.md) for how often it gets this
right.

## 4. Compare models on your examples: Save as task set › Benchmarks

After a prompt test, choose **Save as task set**. Your examples are saved with
the version that passed the most. Then choose **Benchmark models on it**. The
wizard opens with that task set already chosen. Add the models from step 1, set
a limit, and run. If the test used an AI grader, the wizard asks for a grader
model too. It may not be one of the models you compare, and its calls count
toward the limit.

For local models, keep **Let local models think first** off unless you want to
measure thinking mode. Small thinking models often use the whole token limit
before they answer. In our live run, Qwen 3.5 2B went from 4/11 to 11/12 with
thinking off.

The run page shows scores, cost per 1,000 tasks, and a paired comparison of the
top two. The same "clearly" rule applies.

## 5. Check whether a cheap model is enough: Cheap first, then escalate

On a finished run with two or more models, this card replays the run. The
cheapest model answers first. Its answer is kept when it is complete and has the
task's format: a number, a single choice letter, or valid JSON. Otherwise the
best model's stored answer is used, and both calls are counted. The replay
reuses stored answers, so it costs nothing.

If the cascade is "not clearly different" from the best model at a fraction of
its cost, route that task type cheap-first. For free-text tasks the format check
can only catch empty or cut-off answers, so expect few escalations there.

## Honest limits

- Few examples rarely prove a difference. 20 or more paired tasks give the
  statistics something to work with.
- Picks reflect your taste on your prompts. They are labeled as such and never
  shown as measured quality.
- Benchmark answers are scored by rules (or an AI grader you choose). A rule
  can be wrong about a correct answer. Check **Show answers** and the Tasks tab
  before you trust a score.
- Compare benchmark runs only when their scorer versions match (Setup tab).
