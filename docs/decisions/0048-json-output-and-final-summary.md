# 0048. `--json`, check's final summary, and a next step on every error

- Status: accepted
- Date: 2026-12-05

## Context

Phase 4's spec asks for three things in the CLI's output:
- **A final summary** for `check`: the Shakedown Score, pass rate per task, the top 3 findings with one-line fixes, verified lift per fix, cost, duration, the path to the report, and a hint to run `shakedown view`.
- **`--json` for machines.** No colours when stdout isn't a terminal, and `NO_COLOR` respected (both already true).
- **Every error says what happened, why, and what to do next.**

Before this step:
- `check`'s summary printed cost and paths first and the score last, in the middle of the analysis.
- No command had `--json`.
- About 20 user-facing errors had a message but no next step. Six copies of a small `readJson` each said "is not valid JSON" with no advice.

## Decision

### `--json`

- **One document on stdout, nothing else.** With `--json`, the context's human `stdout` becomes a no-op, and the real stdout is kept as `jsonOut`. A command can't leak text into the JSON by mistake, because it has nowhere to write it. Progress and warnings stay on stderr.
- **What's in it: the records the command saved.** Every document has `schemaVersion`, `ok` and `durationMs`. On success it also has `command`, plus the same shapes as the files on disk (`check.json`, `analysis.json`, fix and experiment records), and the path they're saved at. `run`, which saves a folder per run, lists each run's id, path, verdict, cost and time. There's no second "JSON view" of the data to keep in step with the files.
- **Errors are JSON too.** `{ok: false, error: {code, category, message, hint?}}`. `code` is the `ShakedownError` code; `USAGE` for commander's own errors (unknown option, missing argument); `INTERNAL`, with a link to report it, for anything else. The exit code is the same as without `--json`.
- **`--help` and `--version` stay text.** They're asked for by a person.
- **The flag is read before parsing.** `wantsJson(argv)` looks at argv before `--`, so an error that commander raises while parsing (before any action runs) is still printed as JSON.
- **Not on `review` and `label`.** They ask questions; there's no non-interactive result to print.

### `check`'s summary

Most important first:
1. the header (URL, tasks written, model, repeats);
2. the Shakedown Score;
3. each task's passes;
4. warnings;
5. the top 3 findings, each with its fix and measured lift on one line each;
6. one line on fixes;
7. a blank line, then cost and the time the whole check took;
8. every file saved: tasks, record, analysis, fixes, experiments.

The analysis block is the same code as `shakedown analyze`'s, with its own score line and record path turned off, so the score and paths aren't printed twice.

The `shakedown view` hint is added in step 4.3, when the command exists. A hint to a command that isn't there yet would be the first thing a stranger tried.

### A next step on every error

- Every user-facing `ShakedownError` now has a `hint`, or a message that already says what's allowed ("must be a whole number from 1 to 20").
- **A test enforces it.** `error-hints.test.ts` reads the source of every package, finds each `new ShakedownError(...)`, and fails if a non-internal one has neither. Two exceptions are listed in the test, each with its reason. A second test checks that the scan found more than 50 calls, so it can't pass by finding none.
- **One `readJsonFile`** in core replaces six copies. A damaged record says: "The file was edited or cut short. Restore it (from git or a backup), or run the command that wrote it again."

## Alternatives considered

- **A separate JSON shape per command**, designed for scripts. More work, and a second schema to keep in step with the files on disk. The saved records are already versioned and documented in [report-format.md](../report-format.md).
- **JSON Lines (one event per line, as it happens).** Good for a live feed, but the spec asks for a result. A script that wants progress can read stderr, and Phase 4's live view will have its own event stream.
- **Errors as text on stderr even with `--json`.** Then a script must parse two formats and look at the exit code to know which. One shape for success and failure is simpler to consume.
- **Checking hints by review only.** Twenty errors were missing them after three phases of review. A test that reads the source is crude (it looks for the words `hint` or `must`), but it caught every one of the breaks tried, and it costs nothing to run.

## Consequences

- Scripts can run `shakedown check <url> --json | jq .analysis.score.value` and get the same exit codes as a person.
- The JSON is as stable as the record schemas: a change to `analysis.json` changes `analyze --json`. Both carry `schemaVersion`.
- A new error with no hint fails the tests. Adding one to the exceptions list needs a reason in a comment.
- The scan reads text, not the syntax tree. An error built in a helper that adds the hint later would need an exception; none does today.
