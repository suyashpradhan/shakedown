# 0008. CLI parsing with commander, and the exit-code contract

- Status: accepted
- Date: 2026-12-03

## Context

`shakedown` will be used by people in a terminal and by scripts and CI that branch on its exit code (the GitHub Action in v2 most of all). The exit codes are therefore a public API: changing one later breaks someone's pipeline. The CLI must also stay thin (all logic in `core`) and be testable without spawning a process for every case.

## Options

**Argument parser**
1. **commander.** The most widely used Node CLI parser, zero dependencies, subcommands, generated help, typo suggestions. ESM-only since v15.
2. **yargs.** Similar features, larger API, more dependencies.
3. **`node:util` `parseArgs`.** Built in, but no subcommands, help generation or suggestions; we'd rebuild all of that.
4. **citty / clipanion / oclif.** Smaller communities, or (oclif) a whole framework.

**Exiting**
1. Call `process.exit(code)` wherever the CLI finishes.
2. Compute the code and set `process.exitCode`, letting Node exit on its own.

## Decision

- **commander 15.1.0**, pinned exactly, as a dependency of `@shakedown-dev/cli` only (it was already in the agreed stack).
- **Exit codes**, defined once in `packages/cli/src/exit-codes.ts`:

  | Code | Name | Meaning |
  |---|---|---|
  | 0 | `Success` | Ran and met the threshold. Also `--help` and `--version` |
  | 1 | `TasksFailed` | Runs completed, but the pass rate is below the threshold |
  | 2 | `UsageOrConfigError` | Bad command line or bad config: the user must change their input |
  | 3 | `EnvironmentError` | The machine isn't ready: Docker down, missing image or key |
  | 70 | `InternalError` | A bug in Shakedown: an error no handler anticipated |

  Code 70 was added during the Phase 0 review, before this ADR was merged. Without it, an uncaught error makes Node exit with 1, which this contract reserves for "tasks failed", so CI would read a Shakedown crash as a docs failure. 70 is `EX_SOFTWARE` from BSD `sysexits.h`. `bin.ts` catches anything `run()` throws, prints a "this is a bug, please report it" message with the stack trace, and exits 70.

  Code 2 covers both usage errors (unknown option or command, missing argument) and config errors. Both mean "your input is wrong", and 2 is the conventional code for command-line misuse in POSIX shells.
- **`run(argv, io)` returns an exit code and never calls `process.exit()`.** `bin.ts` sets `process.exitCode = await run(process.argv)`. Commander's `exitOverride()` makes it throw a `CommanderError` instead of exiting. `run()` maps its `exitCode` (0 for help/version, 1 for everything else) to our codes.
- **Output goes through an injected `io`** (`stdout` and `stderr` functions), wired to commander via `configureOutput`. Tests pass in buffers.
- **Commands are registered only once they work.** `--help` never lists a command that prints "not implemented".
- **No command:** print help and exit 0. **Leftover words:** `unknown command '<word>'` and exit 2. Commander's default ("too many arguments") is accurate but doesn't tell the user what they did wrong.

## Consequences

- Most CLI behavior is tested in-process and fast (`program.test.ts`). One spawned-process test (`bin.test.ts`) covers the shebang, module resolution and the real exit status.
- Because we never force-exit, output written just before the end is always flushed, even when piped. The catch: anything still running (an open handle such as a timer or socket) keeps the process alive. Phase 1 must close Docker connections and timers properly, which it has to do for cleanup anyway.
- Adding a code later is fine. Changing the meaning of an existing code is a breaking change and needs a major version.
- Typed errors from `core` (Phase 1) will carry an exit code. `run()` will map them here, in one place.
