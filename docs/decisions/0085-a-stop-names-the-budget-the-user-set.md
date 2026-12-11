# 0085. A budget stop names the budget the user set, and only when it stops something

- Status: accepted
- Date: 2026-12-11
- Changes: the orchestrator's stop reason ([ADR 0024](0024-orchestrator.md), [ADR 0046](0046-step-and-spend-limits-per-run.md)); the check's budget split ([ADR 0034](0034-check-command.md))

## Context

After rc.2 was published, the ACME pilot checked the budget fix ([ADR 0082](0082-calls-in-flight-count-toward-the-limit.md)) live. It ran `check --tasks-dir --budget 0.05`: 4 tasks × 2 repeats, with no fixes or experiments. The spending was right: the check spent $0.05003 of $0.05, where rc.1 went to about 5× its cap. The message it printed was wrong twice:

> Not starting more runs: the total budget of $0.045 is spent ($0.0500)

- **$0.045 isn't the budget the user set.** A check gives its agents a share of `--budget`, after keeping some back for analysis. The orchestrator sees only that share as its `maxUsdTotal`, so it called the share "the total budget".
- **No run was held back.** The budget ran out on the 8th run of 8. Every planned run had already started, yet the line said "not starting more runs". `check.json` also stored that sentence as the check's `stopReason`, whose meaning is "why planned runs never started".

## Decision

- **`runAll` takes an optional `wholeBudgetUsd`.** A check passes its `--budget`. When the agents' share is smaller than that, the reason reads "the agents' $0.045 share of the $0.05 budget is spent ($0.0500)". Without it, as for `shakedown run`, or when the share is the whole budget, the reason is unchanged: "the total budget of $0.5 is spent".
- **A stop happens only while a planned run is still waiting.** Once the last run has started there is nothing to stop. No `stopping` event is sent and no `stopReason` is stored. The same applies to the other stop, a provider refusing the key: each run's own verdict already says why it ended.

## Consequences

- Spending doesn't change. The only change is that the message is true.
- `skipped: 0` and no `stopReason` now always go together, so readers of `check.json` can rely on `stopReason` meaning "runs were held back".
- The new tests cover the share-of-whole wording, a budget that runs out on the last run, and the check passing its budget to `runAll`. A break check undid each of the three changes (each one compiled) and a test caught each one.
