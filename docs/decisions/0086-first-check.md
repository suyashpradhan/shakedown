# 0086. Preview a check before running agents

- Status: proposed
- Date: 2026-12-21
- Builds on [ADR 0034](0034-check-command.md), [ADR 0048](0048-json-output-and-final-summary.md) and [ADR 0078](0078-passes-that-worked-around-the-docs.md).

## Context

A first check can involve a container build, paid task generation, repeated trials and two arms of verification. Someone evaluating Shakedown needs to see an example, know what a check would run and try their setup on a small job.

## Decision

`demo` serves a bundled example through the local dashboard server with the report API disabled. Its JSON output returns the original run counts and the separate experiment, with the source link. It reads no project data and creates no sample runs in the user's history.

`check --dry-run` and execution share the resolved check options. The preview stops before secret enforcement, Docker checks and the session. It projects selected fields into a JSON `plan`. It excludes raw config, environment values, full provider URLs, target URL credentials, query and fragment. Run counts are upper bounds. Estimated model spend is null unless every model is configured as free. Local executable config still runs.

`check --smoke` reduces the plan to one attempt. A smoke check still exercises the real task and sandbox path and uses the usual exit rules. The CLI labels it and skips downstream model calls. Combining both flags previews that exact smaller plan.

## Consequences

No new runtime dependency or report format. The pack test checks the demo files and preview outside the monorepo. When changing check stages or defaults, update both the preview tests and the [command reference](../cli.md#shakedown-check-url).
