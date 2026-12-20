# 0040: Routing simulator

Status: accepted (2026-12-20). Phase C of [the router roadmap](../router-roadmap.md).

## Context

Choosing a routing preset is a guess unless you can see its effect on your own
traffic. Since 0038, request history is durable and keeps each request's
routing features. Prompt text is kept only when prompt logging is on.

## Decision

`POST /admin/api/routing/simulate {days}` replays requests from the last
`days` days (default 7, at most 2,000 requests). It runs on both runtimes and
never calls a model.

- **What is replayed.** Requests are grouped by identical routing features.
  Only the 100 most common groups are planned, once per preset. That bounds
  CPU on Workers. Requests outside those groups, and older entries without
  features, are counted and named in a note.
- **Stand-in request.** Each group becomes a request with the same flags:
  tools, JSON schema, images and max tokens. Its task type is fixed with
  `taskOverride`. Its message is filler of about the recorded prompt size.
  Presets that read the prompt's wording (Smart static) are therefore
  approximate, and the result says so.
- **Presets.** Cheapest (`router/cheapest`), Fastest (`router/fastest`), Smart
  static (`router/smart`) and Large models (`router/large`). Each is compared
  with "What happened", the logged requests' actual cost and latency.
- **Estimates.**
  - Cost is the first planned endpoint's catalog price times the recorded
    prompt and completion tokens, computed in integer pico-USD.
  - Latency is the endpoint's measured time to first byte plus output tokens
    divided by its measured throughput. It is shown only when the endpoint has
    measurements, and its coverage is returned.
  - Fallbacks are not simulated; the first attempt stands for the preset.
- **Determinism.** The seed is fixed and `now` comes from the clock, so the
  same history and catalog give the same result.

## UX

The Routing screen has one card, "Try presets on past requests", with one
outlined button. Each preset is one row showing:

- the estimated cost;
- a plain change against what happened ("75% cheaper", "About the same
  cost");
- approximate latency, or "Latency not measured";
- the main model, and how many requests couldn't route.

With no history, the card shows one sentence and an "Open Playground" button.

## Not done

Quality is not estimated. A cheaper preset is not claimed to be as good.
Benchmarks and the cascade report answer that.
