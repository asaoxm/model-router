# Pick the right model and prompt for your task

This guide is a five-step workflow. Each step uses your own prompts and
examples, and each result says how strong the evidence is. Steps 1–3 take
minutes. Steps 4–5 run a paired benchmark under a spending limit you set.

For one task at a time, start with [the guide on Home](guide.md). This workflow is
for a prompt that you will use many times.

Local Ollama models cost nothing. They are a good place to try the whole flow
before spending money.

## 1. Get a shortlist: Routing › Test routing

Describe the task, or paste a typical prompt, and choose what you can use, such
as Claude, ChatGPT or models on this computer. You get three picks: **Best
result**, **Best value** and **Free on this computer**. Check the guess above
them: a **Coding agent** task costs far more than a **Chat answer**, and one tap
changes it. **Full ranking and reasons** ranks ready models and labels each one with its evidence:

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

## 3. Improve the prompt: Playground › More › Improve prompt

Use this when the right model gives the right content in the wrong shape, or
gets it right only sometimes.

1. Choose one specific model.
2. Variant 1 is your prompt. Put `{{input}}` where each example goes.
3. Add examples, one per line: `input => expected answer`. The local gateway
   takes up to 50 examples, 8 versions and 200 calls. The Cloudflare Worker
   takes 10, 4 and 20, because one Worker request may make only 50 calls.
4. Choose a pass rule: contains, exact (ignores case, punctuation and accents),
   pattern, or an AI grader. Use the grader for free-text answers that no rule
   can check. The expected answer becomes its reference: a model answer, or what
   a good one must say. Pick a grader that is not the model you test, and read
   its reasons under **Show answers**; a small grader makes mistakes.
5. Choose **Suggest versions**, or write up to 3 versions yourself. Suggesting
   is free and fills the empty versions; each one says what it changed, and you
   can edit it before you run:
   - **Rewritten for clarity, Made concise, Given structure:** the local prompt
     editor (a model on Ollama) rewrites your prompt, up to three ways when
     there is room. A rewrite must keep `{{input}}`, numbers, quotes,
     constraints, field names, the output format, length limits, the tone and
     the language; the note says which one a rejected rewrite dropped. It also
     says so when the editor finds nothing to change. A rewrite that is almost the
     same as another version is dropped. With more than one local model, pick
     the **Editor model**; each rewrite says which model wrote it, the first 8
     characters of its weights digest, temperature 0 and seed 0, so you can
     make it again.
   - **Answer only:** asks for just the answer. Offered for contains, exact and
     pattern checks, which read the answer itself.
   - **Brief reasoning first:** asks for a few short steps, then the answer.
     Offered for contains and AI-grader checks, where extra text can still
     pass. Answers get longer and cost more.
6. With 3 or more versions and examples, you can **Screen versions first**.
   Every version runs on the first third of the examples, and only the
   original and the better half go on. That saves calls, so more versions fit.
   The comparison then uses only the examples after screening: the ones that
   chose the survivors would flatter them.
7. Set a spending limit. It is required, and the test stops when it is reached.
   The form shows how many calls the test makes. Then choose **Run test**.

Each version shows its pass count and a likely range. A version is called
**clearly better** only when an exact paired test says so after correcting for
the number of versions. Otherwise the result reads "no clear difference". With
few examples, that is the usual result. It means you should add examples, not
that the versions are equal. Even 5 passes against 0 is not clear with 5
examples (p = 0.0625); 6 against 0 is. When a version is better but not
clearly, the summary says about how many more examples like yours would make
the difference clear.

When a version is clearly better, the results show it with **Use this
version**, which puts it in the composer. Otherwise nothing is recommended.

### Check other models, and keep your versions

When a version is recommended, **Check on other models** runs the original
and that version on up to three other models, within the same spending limit
for all of them. A prompt tuned for one model can hurt another; keep the
original for a model where the version is clearly worse. Each model gets its
own verdict, corrected for the number of models checked.

**Save to history** keeps every tested version with its score, model and pass
rule under a name you choose. **More › Prompt history** lists them, shows what
changed from the version saved before, and puts any version back in the
composer. Versions are saved only when you choose to.

### Import examples and check JSON

**Import examples** reads a CSV or TSV file with input and expected columns,
a JSONL file, or a JSON array, in your browser. The pass rule **Answer is
JSON equal to the expected JSON** suits structured output: key order and
text around the JSON do not matter, but every key and value must match.

### Reuse real requests

**Add from Activity** turns requests you already sent into examples: the
prompt becomes the input and the reply the expected answer, which you should
check. It needs prompt logging: `LOG_PROMPTS=true` on the gateway and
**Store prompts** in Settings › Data & privacy. Streamed replies are never
stored.

### Keep a prompt from getting worse: prompt checks in CI

Save a prompt, its examples, a pass rule and a lowest pass rate in
`prompt-checks/<name>.json`. Add `baseline` with the version it replaced to
also fail when the new one is clearly worse. Then run:

```bash
pnpm prompt:check
```

It runs every check against the gateway at `GATEWAY_URL` (default
`http://127.0.0.1:8787`) and exits 1 when one fails. Each check spends at most
its own `budgetUsd`.

### Fix from failures

After a run, when the original failed at least two examples, choose **Fix from
failures**. The local editor reads the failed answers (input, expected answer,
what the model said) and writes a version that avoids that kind of mistake,
for example "reply with the city alone". It is free. Run the test again to score
it.

Three rules keep the fix honest:

- **Held-back failures.** Every other failure is held back: the editor sees
  failures 1, 3, 5 and so on, and never sees the others. A fix that only
  memorized what it saw does no better on the held-back ones.
- **Not scored on what it saw.** A fixed version is not run on the examples it
  learned from. Its pass count and its comparison with the original use only
  the other examples. The table shows "N not scored".
- **No answer leaks.** A version that contains an expected answer, or names a
  test input, that the original did not already contain is rejected when it is
  suggested. Any version you write yourself is checked the same way when the
  test runs, and is not scored on an example it gives away. Matching ignores
  case, accents and punctuation, on whole words; an AI grader's reference leaks
  when any run of six of its words appears.

One click is one round. Look at the answers, fix again if you like; each round
costs only the test you run.

Suggestions never include your own examples as demonstrations: a demonstration
gives its answer away, so the version could not be scored on it.

To clean up a rough draft first, use **Optimize prompt**. The editor asks a clarifying question
when the draft cannot be answered as written. For everyday calculations it also asks for a value
the draft forgot, if `router-prompt:4b-v1` or `qwen3.5:4b-q4_K_M` is installed. Read a rewrite before you use it: it can
still lose a detail. See [prompt-test-set.md](prompt-test-set.md) and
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

### Use the winner for routing

When one model is clearly better than every other model in a finished run,
**Use for routing** offers **Route <task type> to <model>**. That rule sends
requests the router classifies as that type to the model first, ahead of the
routing file's rules. The run's evidence is checked again when you add it,
and **Remove** undoes it. With no clear winner, the card says which model it
could not beat.

### Watch for drift

**Re-run on a schedule** repeats a finished benchmark daily, weekly or every 6
hours, each run under its own limit, and says which models got clearly better
or worse than the run before. It runs on the local gateway, with probes on
(`PROBE_ENABLED=true`, `PROBE_DAILY_BUDGET_USD`), and uses free models only
unless `PROBE_INCLUDE_PAID=true`.

**Quality vs cost** marks the models worth considering: those that no other
model beats on both score and cost.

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
