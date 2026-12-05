# 0045. A fix may not use the task's own values

- Status: accepted
- Date: 2026-12-05

## Context

The first real `AGENTS.md` fixes (ADR 0044) were written for the Entur check with two small models (`.shakedown/checks/20261204-182216-developer-entur-org-64a5`), $0.21 for 4. Every fact about the API in them came from the docs page: the endpoint, the `ET-Client-Name` header, the rate-limiting policy and the licence. But three of the four were fitted to their tasks:
- The trip fix had the task's `trip` query from Oslo S (`NSR:StopPlace:59872`) to Bergen (`NSR:StopPlace:548`), the client name and the `fetch` call: most of `trip.mjs`.
- The quays fix had the exact query for the task's stop and the task's fallback for a quay with no name.
- Another had both tasks' queries with their own values.

`verify` re-runs the finding's own tasks (ADR 0042). A fix that carries their answers would show a lift that measures the answers, not the fix.

The fixer was already told "don't solve the task", but code checked only for 8 words in a row copied from the prompt (ADR 0041). Stop ids inside a query never trip that.

The docs page uses both stop ids in its own examples (URL-encoded in links). So "a task value the docs don't have" would have let every one of these fixes through.

Two fixes also said Google and GitHub are blocked. That's Shakedown's sandbox, not the product: an `AGENTS.md` Entur shipped would be wrong to say it.

## Decision

**Code refuses a fix that contains a task's own values** (`taskValues` and `sharedTaskValues` in `core/src/fix/edits.ts`, checked with the copy check in `fixer.ts`). This applies to every fix kind: a page patch's added text, an `AGENTS.md`, and a proposed error message.
- **A task value** is a token from the task's prompt that is an identifier or a file name:
  - an identifier has a digit together with `:`, `.` or `_`, or is a run of 5 or more digits: `NSR:StopPlace:59872`, `NSR:Quay:550`, `59.911`;
  - a file name is a lowercase name with a code or data extension: `trip.mjs`.
- **Left out:** URLs (where the docs and API are is the point of a fix), small numbers (`500`, `24-hour`) and words.
- **Matched whole:** `NSR:StopPlace:548` doesn't match inside `NSR:StopPlace:5480`.
- **Even if the docs use the same value**, it's refused. The fixer can use a placeholder such as `<id>`, or another example from the docs.
- A refused answer is sent back once with the values named, like any broken answer (ADR 0041).

**The fixer is told two more rules:**
- Don't use the task's ids, coordinates, file names, counts or output format.
- Say nothing about the test environment: hosts blocked in the runs were blocked by the sandbox.

Code enforces the identifiers and file names. Counts, output formats and sandbox remarks are in the prompt only.

On the four real fixes, the check refuses three, each for the stop ids. It passes the departures fix, which gives the docs' own example fields with a placeholder id. In the six real prompts it finds no false values: no words, small numbers or URLs.

## Alternatives considered

- **Refuse only task values the docs don't have.** That was the first plan. It fails here: the generator took the stop ids from the docs' examples, so every fitted fix would pass.
- **Verify on held-out tasks** (new tasks the fixer never saw). That's the stronger test, and the report already labels same-task lift as optimistic (ADR 0042). It costs a generation per experiment, so it stays a later option. The guard is needed either way: a fix shouldn't carry answers.
- **Have a model judge whether a fix solves the task.** That's another paid call that would need its own calibration. A deterministic rule is cheaper, and easy to explain in a report.
- **Catch small numbers too** (`numberOfDepartures: 5`). Numbers under 5 digits are everywhere in docs and examples, so this would refuse good fixes. It's left to the prompt.

## Consequences

- The four Entur fixes from before this change are still in `fixes.json`. Run `shakedown fix` again before `verify`, and it replaces their records.
- A fix can still fit its tasks in ways the rule can't see: a count, an output format, or a field list that matches one task exactly. The lift is still labelled optimistic, and held-out tasks remain the real answer.
- A fix about an id the product's users really need, for example a sandbox account id that the task also uses, can't name it. The fixer would have to describe it, or point to where the docs list it.
- The rule applies to fixes for any target, not just Entur.
