# 0046. Enforce each run's step limit and spend limit while the agent runs

- Status: accepted
- Date: 2026-12-05

## Context

The first real experiment (ADR 0044's result) cost $0.91. $0.79 of that, 86%, went on two runs: mistral-small looped until the 7-minute time limit.
- One ran `node departures.mjs` and `cat departures.mjs` 163 times, $0.45.
- The other edited and re-ran the script 68 times, $0.34.
- Each model call carried up to about 45k tokens of context.

Two limits meant to stop exactly this already existed, and neither was enforced. ADR 0024 deferred both because OpenCode's output was read only after it exited:
- **`maxSteps` on every task** (40, 60 or 80 by difficulty when generated). This task's was 60.
- **`budget.maxUsdPerRun`** in the config (default $2). `check` and `verify` pass the smaller of it and their own budget, $1 in that experiment.

The time limit was the only thing that ended a run early. A cost cap alone wouldn't have saved this one: the $1 limit is above both runs' cost. The step limit would have: 60 model calls, against 165 and 139.

How many model calls do real runs use? Across the 119 runs saved so far (2026-12-05):
- passing runs used at most 12;
- failed runs used at most 36;
- only the looping, incomplete runs passed 40 (139 and 165).

## Decision

**Stream OpenCode's events, and stop the run when a limit is reached** (`watchRunLimits` in `runner/src/opencode.ts`):
- `runOpenCode` reads stdout as it arrives and counts each `step_finish` event (one model call) and its `cost`.
- **The spend limit:** when the run's cost reaches `maxUsd`, the run ends as `aborted`.
- **The step limit:** after the `maxSteps`-th model call, the run ends as `max_steps`. A step is one model call. That's the unit OpenCode reports, the one that costs money, and the one the data above separates cleanly.
- If both limits are reached on the same call, the spend limit wins.
- The reason goes into the trajectory (an `error` step from the runner) and into the verdict's first reason, for example "Shakedown stopped the run at its step limit: 60 model calls, the task's maxSteps."
- **Both end as `incomplete`, like a timeout.** The run counts against the pass rate, because a loop is the agent's own failure. It isn't an infrastructure error.
- A stopped run's exit code, and any error OpenCode prints as it dies, aren't treated as OpenCode failing.

**Stopping a command in the sandbox** (`RunEnvironment.exec`'s new `signal`, in `runner/src/run-environment.ts`):
- Every command already runs under coreutils `timeout --kill-after=5s`, inside the container. On a stop, Shakedown sends SIGTERM to those `timeout` processes, found through `/proc`, because the image has no `pkill`.
- `timeout` passes the signal to the command's whole process group, and sends SIGKILL 5 seconds later, just as when its time is up.
- `exec` reports `stopped`, never `timedOut`, for a command it stopped.
- `runDocker` gains `onStdout`, so output can be read while the command runs. The result still holds all of it.

**The limits come from what already exists:** `task.manifest.maxSteps`, and the run's `budget.maxUsdPerRun` as `check`, `verify` or the config set it. There's no new setting.

## Alternatives considered

- **`kill -TERM -1` as the sandbox user.** That was the first version. The kernel spares PID 1 (`docker-init`), but not its only child, the `sleep infinity` keepalive. Killing that stopped the container, and the checks that run afterwards failed with "container is not running". A test caught it.
- **Count tool calls instead of model calls.** Tool calls track model calls closely in the data (the most a passing run made was 12 of each). But a model call is what costs money, and what OpenCode marks clearly.
- **OpenCode's own `steps` agent setting.** ADR 0024 found it forces a text-only answer rather than stopping, which is unverified. Stopping it ourselves is certain and works for any agent whose events we can read.
- **Spot loops directly** (the same command run many times). That's more precise, but heuristic. A step limit is simple, already declared per task, and enough to bound cost.
- **Lower the default `maxUsdPerRun`.** That's a judgment about budgets, not this fix. With steps enforced, the spend limit is the backstop for an expensive model with few steps.

## Consequences

- A loop like the ones above now ends after `maxSteps` model calls, about 60 here, instead of running for 7 minutes. At its average cost per call, the $0.45 run would have stopped at about $0.16.
- `max_steps` and `aborted` now appear as exit reasons. Reports already treat both as `incomplete`.
- A task with too low a `maxSteps` will now cut good runs short. The generator's 40/60/80 is 3 or more times the most any passing run used. Hand-written tasks should leave the same margin.
- Raw events from OpenCode 1.19.6 name the event `step_finish`. If a later version renames it, the limits stop firing, and only the timeout bounds a run, as before.
- The existing time-limit test checked "nothing left running" with `pgrep`, which the image doesn't have, so it always passed. It now reads `/proc`.
