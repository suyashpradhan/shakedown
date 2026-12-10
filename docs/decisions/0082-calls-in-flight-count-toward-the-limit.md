# 0082. Model calls in flight count toward the spend limit

- Status: accepted
- Date: 2026-12-11
- Changes: the spend limit in the LLM gateway ([ADR 0028](0028-llm-gateway.md))

## Context

In the ACME pilot's edge scenarios I ran `shakedown check http://localhost:3000/docs -n 4 --budget 0.03`. It stopped with:

```
error [BUDGET_EXCEEDED]: writing task "…": model calls have cost $0.0575, which reached the limit of $0.03
  written: Pay for an order safely with a retry, then refund part of it
```

The model-call cache showed what really happened:
- the plan call cost $0.018;
- then three task-writing calls ran at once, costing $0.040, $0.037 and $0.054.

**The run spent $0.148 on a $0.03 limit, about 5×, and the error said $0.0575.**

There were two causes:

1. **The gateway checked the limit against finished calls only.** Each call that started while others were in flight saw the same spend and went ahead. The code's comment admitted this: the total could pass the limit "by at most one call per concurrent caller". With four writers, that's four calls.
2. **`mapLimit` rethrew the first error while the other items kept running.** Their spend was never counted in the error, and their "written:" lines printed after it.

## Decision

**Calls in flight count toward the limit, at their estimated cost.** The goal is that concurrent callers spend no more than one caller would: the total can pass the limit by at most one call, never one per caller.

- **A call alone** may start while the spend is under the limit, as before. So small sub-budgets, such as the classifier's tenth, still get their first call.
- **A call beside calls in flight** must fit with them: spent, plus their estimates, plus its own, must stay within the limit. If it doesn't fit, it **waits** for them instead of being refused. So a run with room in its budget is as parallel as before (tested), and one near the limit turns sequential.
- **The estimate** is the highest price per token seen so far, times the prompt (about 3 characters a token, rounded up) plus `maxOutputTokens`. Before any call has finished there's no price, so a second call waits for the first. A high estimate only costs a little waiting.
- **Once the limit is reached,** a call waits for the calls in flight before raising `BUDGET_EXCEEDED`. So the error states the whole spend.
- **`mapLimit`, after a failure,** starts no new item and waits for the items in flight before it throws the first error. Nothing lands after the caller has moved on: no unreported spend and no late lines.

I rejected two alternatives:

- **Refuse instead of waiting.** A call that doesn't fit beside others now could fit once they finish. Refusing would cut how much work a budget buys and make the result depend on timing.
- **Estimate from a price table.** OpenRouter reports cost per call, and a local table goes stale. The price learned from this run's own calls is right for this run's model.

## Consequences

- The ACME case can't happen again: after the $0.018 plan, the writers' estimate doesn't fit in $0.03. So one writer runs alone, the spend passes the limit, and the rest are refused.
- The first wave of concurrent calls starts one at a time until one has finished. That's a few seconds at the start of a stage.
- The tests cover five concurrent calls on a tight limit (two sent, $0.003 reported), three concurrent calls on an ample limit (in flight together), and `mapLimit` waiting for what's in flight.
