# 0039: Quality-checked cascade (`router/cascade`)

Status: accepted (2026-12-20). Phase B of [the router roadmap](../router-roadmap.md).

## Context

A successful API response is not always a usable answer. The policy has had
`escalateOnVerifierFail`, but that switch needs a task-specific verifier, and
live requests have none. We want a cheap-first mode for live traffic that
escalates only on failures we can detect without an answer key.

## Decision

`router/cascade` is a model name. It is handled in the gateway, not as a
policy virtual model, because the router plans exactly once per call.

1. **Start.** The request is assessed as usual:
   - A complex request, or one with images, goes straight to `router/large`.
   - Any other request goes to `router/tiny`, which serves tiny and small
     models.
2. **Check.** A non-streaming answer from the small model fails the check
   when:
   - it was cut off at the token limit (`finish_reason: length`);
   - it is empty with no tool call;
   - it is a refusal (an explicit `refusal` field, or a short answer that
     opens with a refusal phrase);
   - JSON was asked for and the answer does not parse, after allowing one
     fenced json block.

   A weak but valid answer passes. The check never judges quality it can't
   measure.
3. **Escalate once.** When a check fails, `router/large` is planned and run
   once. If it fails too, the small model's answer is returned. The large
   model's failure is still logged for provider health (0038).
4. **Streams are not checked.** Streaming stays pass-through. A stream starts
   at the small model, and the trace says it was not checked.

The response header `x-router-cascade` tells the caller what happened:

- `passed`: the small model's answer passed the check;
- `skipped`: the request went straight to the large model;
- `unchecked`: a stream from the small model;
- `escalated; reason=<check>`: the large model answered;
- `escalation_failed; reason=<check>`: the large model failed, so the small
  model's answer was returned.

The request log entry sums the cost and tokens of both calls and lists both
calls' attempts. Its trace signals hold one plain sentence per step, for
example "JSON was asked for, but the answer was not valid JSON. Asked a large
model once."

## UX

Playground's model picker has one new option, "Cheap, then checked". There is
no setting to tune. Activity shows the steps in the request's routing
details.

## Not done

There is no answer-key check, such as running code. Benchmarks already handle
that with scorers. An answer is escalated at most once.
