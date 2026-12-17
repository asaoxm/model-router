# 0026: Local thinking setting for benchmark runs

## Context

A 12-task benchmark on two local models (2026-12-16) showed Qwen 3.5 2B
returning an empty answer on 7 tasks. Its thinking phase used the whole
256-token output budget. Playground already sends `reasoning: { effort: "none" }`
for `ollama/*` models, so benchmarks measured a different mode from the one
people use.

## Decision

- `RunConfig.localThinking: "on" | "off"`. The schema default is `"on"`, so
  stored runs and API callers keep the meaning they were measured with. The
  benchmark wizard sends `"off"` unless the user turns on
  "Let local models think first". The switch is shown only when a local model
  is a candidate. The run's Setup tab shows the value.
- `BenchExecutor.execute` takes `disableLocalThinking`. The gateway executor adds
  `reasoning: { effort: "none" }` only for `ollama/*` models. Cloud models never
  get it, because not every cloud provider accepts effort `"none"`.
- Prompt-variant tests always set it, matching Playground.
- The setting is part of the run config, so it is included in the config hash and
  in clones.
