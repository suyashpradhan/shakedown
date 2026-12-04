# 0026. Example tasks ship with reference solutions, and a test runs them

- Status: accepted
- Date: 2026-12-04

## Context

Phase 1 ends with example projects people can run and copy: Open-Meteo (a free weather API, no key) and Stripe (test mode). An example task is only useful if a correct answer passes it and a wrong answer fails it. If a check is too strict, or a regex has a typo, every agent fails, and the report blames the docs. With a real agent we can't tell "the task is broken" from "the agent got it wrong": both look like a failed run.

## Decision

**Every example task has a reference solution:** the files a careful developer would write, in `examples/<project>/solutions/<task-id>/`. They sit beside `tasks/`, not inside a task folder, because a task folder is copied into the sandbox and the agent would see them. A test checks they stay out.

**`examples.live.test.ts` runs every task through the real orchestrator with a scripted agent.** The agent copies the solution into the workspace and runs it once, as a real agent would after writing it. The real proxy records the requests, and the real checks judge them. Every task must pass. A deliberately wrong solution must fail the check meant to catch it: a Checkout Session for two shirts instead of one fails only `sells-one-shirt-for-20-usd`.

- It calls no model, so it costs nothing, but it calls the real Open-Meteo and Stripe APIs, so it's opt-in (`SHAKEDOWN_LIVE_TESTS=1`).
- An offline test, run every time, loads each example config and task, and checks each task has a solution.

**What makes these checks good**, written into [tasks.md](../tasks.md) for task authors:

- **Check the outcome, not the method.** "Prints a temperature" passes `fetch` or an SDK alike.
- **Pair output with a recorded request.** Output alone can be hard-coded; a request the proxy recorded can't.
- **Ask the API what was created when the request alone isn't enough.** The Checkout check reads the session's line items back from Stripe, so a wrong amount fails even when every request returned 200.
- **Pin what the docs should teach.** Current conditions rather than a forecast, and the archive API for past weather: an agent that misses them failed to find something the docs should make findable. The current-weather check accepts the legacy `current_weather=` as well as `current=`, because both work. Whether a deprecated parameter should fail is a scoring question for Phase 3, not a pass/fail one.

## Consequences

- Building the examples this way found real bugs before any agent ran: a YAML quoting trap in a task file, Stripe's SDK bypassing the proxy ([ADR 0025](0025-proxying-library-agents.md)), and a wrong-solution test that Stripe itself rejects (it refuses a 20-cent payment). None of them would have been visible from failed agent runs.
- Phase 2 generates tasks. The same rule applies there: a generated task needs evidence that it can be passed before it's used. Generating a reference solution with each task, and running it, is the obvious way.
- Running the Stripe test creates test-mode customers, products and sessions in the account whose key is used.
- The first real runs (5 tasks, Claude Haiku 5.5) all passed without opening a single docs page: the model knew both APIs from training. Each task is still a fair task, so the examples stay. But a pass now needs a second fact next to it, whether the docs were read, before it says anything about the docs. Phase 3 adds that count. Tasks that need the docs to pass are Phase 2's job.
- Real APIs change. If the live test starts failing, the cause may be the API (a renamed parameter) rather than our code. That's useful too: our own examples went stale the way docs do.
