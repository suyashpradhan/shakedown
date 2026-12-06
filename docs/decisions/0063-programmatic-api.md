# 0063. The programmatic API: `createShakedown().check()`

- Status: accepted
- Date: 2026-12-07
- Builds on: [ADR 0034](0034-check-command.md) (`check`), [ADR 0046](0046-step-and-spend-limits-per-run.md) (stopping a run early)

## Context

The spec promises `@shakedownhq/core` as a documented API: `createShakedown()`, a `check()` with a typed event stream, an `AbortSignal`, and semver from v0.1.0.

Core already had the whole pipeline, `runCheckSession`, which the CLI calls. But it wasn't something to promise to users:
- **Its events are internal.** They're nested (generation, run, analysis, fix, verify), each wrapping its own event type, and they carry whole tasks and plans.
- **Its options are internal too.** It takes a loaded config, resolved secrets and stand-ins for tests.
- **Nothing could stop it but the process.** The CLI's Ctrl+C handler removes containers and exits. A library can't exit its caller's process.

## Decision

The user chose four things:

1. **An abort that stops everything at once.** The signal is threaded through every slow wait:
   - **Model calls:** the gateway refuses new calls and cancels the one in flight (the AI SDK's `abortSignal`).
   - **Docs requests:** combined with each request's timeout (`AbortSignal.any`).
   - **Agent runs:** combined with OpenCode's own early-stop controller from ADR 0046, so the command in the sandbox gets SIGTERM.
   - **Reference solutions,** while tasks are proved.
   - **The orchestrator** starts no new run, and treats the cut run like a run Docker lost: it's left without `endedAt` and its containers are removed.
   - **The session** checks between steps.

   Everything throws one new error code, `ABORTED` (category `usage`: the caller's doing). No step swallows it: the steps that skip one item's failure only catch `LLM_FAILED` and `BUDGET_EXCEEDED`, which I checked one by one.
2. **A small public event union, mapped from the internal events.** Nine flat events: `phase`, `docs-read`, `task-proved`, `run-started`, `run-finished`, `run-classified`, `fix-written`, `experiment-measured` and `warning`. The internal events can change without a major version. Records that are already saved file shapes (classifications, fixes, experiments) are passed as they are.
3. **A flat report.** `checkId`, `dir`, `shakedownScore`, `score`, `passRate`, `costUsd`, `findings`, `fixes`, `experiments` and `check`: the saved records plus the headline numbers, as in the spec's example.
4. **Models as OpenRouter ids.** For example `models: ["anthropic/claude-haiku-5.5"]`. A provider field can be added later without breaking that.

Also:
- **Options are checked before anything is read,** with the same ranges as the CLI. The error names the option, and its hint points to [api.md](../api.md).
- **The key comes from `options.env`** (default `process.env`), then `.env`. Docker is checked before any model call is paid for.
- **No signal handlers are installed.** That's the caller's choice: the docs example wires Ctrl+C to the signal.
- **What semver covers is limited and written down.** Only `createShakedown`, its types, and `ShakedownError` with its codes. Core still exports everything the CLI uses; [api.md](../api.md) says those exports may change.
- **The docs example is tested.** `api-docs.test.ts` type-checks [api.md](../api.md)'s first `ts` block against the built package.

## Consequences

- **A check stopped before its runs end saves no `check.json`.** Its finished runs are saved under `runs/` but belong to no check. A check stopped later keeps the `check.json` it had already written.
- **Stopping a run in flight is tested only with Docker.** That test is in `orchestrator.test.ts`, which runs in CI. The rest of the plumbing has unit tests.
- **The CLI doesn't use the API.** It keeps calling `runCheckSession`, so it can print the internal events in detail. Both share the same pipeline, so they can't drift on what a check does.

## Alternatives considered

- **Checking the signal only between steps.** Much less code, but a stop could wait for runs in flight: up to a task's time limit, minutes.
- **Passing the internal events through.** No mapping code, but every internal change would become a breaking change.
- **Returning the dashboard's report bundle.** One shape everywhere, but nested, bigger, and read back from disk.
- **`"openrouter/<id>"` strings, as the spec sketched.** Model ids already contain a slash, so the prefix reads badly, and OpenRouter is the only provider.
