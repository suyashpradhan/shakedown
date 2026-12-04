# 0043. Runs cut short by the host or a lost connection are infrastructure errors

- Status: accepted
- Date: 2026-12-04

## Context

The 8-task EyeWall check (`.shakedown/checks/20261204-173543-api-eyewallanalytics-com-7e69`) had one failed run out of 24, `nhl-scorecard-summary` r1. The classifier called it `agent_limitation`, with high confidence: "the agent guessed scorecard URLs, then stopped after reading the OpenAPI doc". The agent hadn't stopped. Its records and the Mac's power log show what happened:

- The agent's last step finished with `reason: "tool-calls"`: the model asked for a tool, OpenCode ran it, and another model call was due. That call never shows up, in the agent's events or in the proxy's recording.
- The Mac went into "Clamshell Sleep" at 17:43:10 UTC and woke at 17:50:03 (`pmset -g log`). The only other run going, r2, hadn't sent its prompt yet. It sent it at 17:50:04 and passed.
- After waking, r1 was at its 420-second limit. OpenCode exited with code 0 and printed no `error` event, so the adapter said `completed` (ADR 0021). The checks then failed the run, because `scorecard.mjs` didn't exist.

So a run the computer slept through was counted as the agent failing, and the classifier explained it. In a check that's a wrong finding. In an experiment (ADR 0042), sleep lands on whichever runs were going, so it can fake or hide a lift.

Two things were missing:

1. **The adapter trusted exit code 0.** OpenCode exits cleanly when a model call's connection dies. It printed no error event.
2. **Nothing noticed the host stopping.** The sandbox, the proxy and the agent froze together, and on waking the time limit, measured on the wall clock, was spent.

## Decision

**A turn cut short is an infrastructure error** (`CUT_SHORT` in `runner/src/opencode.ts`). If OpenCode exits 0, wasn't stopped by the time limit, reported no error, and its last model call ended with `tool-calls`, the run is `infra_error`. The reason is added to the run's trajectory (an `error` step from the runner) and to the verdict's reasons. An agent that finishes on its own ends on a `stop` call. Of the 45 saved runs whose raw events include a finish reason, 44 ended with `stop`, and the one that ended with `tool-calls` is the run above.

**A run the computer slept through is an infrastructure error** (`HostPauseWatch` in `core/src/host-pause.ts`):
- `runAll` starts a watch that ticks every second. While the host sleeps, timers don't fire, so the first tick after waking sees a gap on the wall clock. A gap over 30 seconds is recorded as a pause.
- Each run measures from the agent's start to the end of its checks. If a pause overlaps that stretch by more than 2 seconds, the run is `infra_error`, with the reason "the computer slept or paused for about N minutes during the run". The check results are kept in the verdict, but they don't decide it.
- Asking first ticks, so a pause that has just ended is counted even if the timer hasn't fired since waking.
- A recorded pause runs from the last tick before it to the first tick after, so it can reach up to a tick past the real one at each end. Hence the 2-second slack: a run that starts just as the computer wakes isn't marked.
- A clock set back (NTP) is no pause. A clock set forward by more than 30 seconds would mark the runs going at that moment. That's rare, and it only leaves a run out, never fails one.

Both end as `error` verdicts, so they already stay out of pass rates (ADR 0034), aren't classified (ADR 0038) and aren't counted in experiments (ADR 0042).

## Alternatives considered

- **Compare Node's monotonic clock with the wall clock.** That was the first plan. On Linux the monotonic clock stops during suspend, but on macOS libuv reads `mach_continuous_time`, which keeps counting through sleep (libuv's `src/unix/darwin.c`; Node 22.23 ships libuv 1.51). The two clocks agree, so this sees nothing on a Mac.
- **Ask the OS.** `sysctl kern.waketime` on macOS, or `/proc/uptime` against `CLOCK_MONOTONIC` on Linux. That works, but it's different code per OS, and it still needs a run's time window. The heartbeat works the same everywhere.
- **Keep the computer awake** (`caffeinate -i` while runs go). It prevents idle sleep, but not a laptop's lid closing on battery, which is what happened here. It may be worth adding as well; detection is needed either way.
- **Retry the run.** It's tempting, but the run already cost money, and a retry policy is its own decision (deferred since ADR 0024). Leaving the run out is honest, and the check reports it as an error.
- **Treat any last reason other than `stop` as cut short** (`length`, `content-filter`, `error`). There's no evidence of those yet, and `length` (the model ran out of output tokens) is arguably the agent's own limit. Only `tool-calls` is proven.

## Consequences

- Runs the host slept through, or whose model connection died between calls, now say "Infrastructure error" with the cause, and no finding is made from them.
- The run already on disk (`20261204-174257-nhl-scorecard-summary-r1-1b60`) is unchanged: records are written once. Re-running the check would leave such a run out.
- A pause during sandbox setup, before the agent starts, isn't counted: the agent hadn't begun, and in the case above that run passed.
- Raw events are OpenCode 1.19.6's. If a later version names the finish reason differently, the cut-short rule stops firing, which shows up as the old behaviour, not as false errors.
- For long paid checks: keep the lid open, or run `caffeinate -s` on AC power.
