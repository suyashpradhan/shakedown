# 0079. What the ACME pilot showed: unproved tasks, spec probes, recovered errors

- Status: accepted
- Date: 2026-12-10
- Builds on: [ADR 0047](0047-shakedown-score.md) (the Shakedown Score), [ADR 0042](0042-experiments.md) (experiments), [ADR 0078](0078-passes-that-worked-around-the-docs.md) (passes that worked around wrong docs)

## Context

Before releasing 0.2.0, I ran 0.2.0-rc.0 the way a pilot company would. "ACME" is a Next.js 16 app with a JSON API behind a Bearer key: customers, orders, payments with refunds, and a social feed. It has every method, ETags with `If-Match`, idempotency keys and cursor pagination. Its docs had four planted mistakes:

1. Payments say amounts are in dollars (`96.11`). The API takes integer cents.
2. Payments name the header `X-Idempotency-Key`. The API reads `Idempotency-Key`.
3. The orders page never says that `PUT` needs `If-Match`.
4. The customers page shows `?page=2`. The API pages by `cursor`.

`shakedown check http://localhost:3000/docs -n 8 --budget 1` cost $0.63, scored 65, and **reported none of the four.**

| Mistake | What happened | Why the report missed it |
|---|---|---|
| 1 and 2 (payments) | The task writer followed the docs. Its reference solution got `422 invalid_amount`, so both payment tasks were rejected. | A rejected task just disappears. The report said "6 of 8 tasks written". |
| 3 (If-Match) | An agent's `PUT` got `428 precondition_required`. It read the error, added `If-Match`, and passed. | A pass that needed a wrong request first counts 0.75, but nothing names the cause. |
| 4 (`page=2`) | No task used pagination. | Not a reporting bug: tasks are a sample. |

The score was also lower than the docs deserved. 9 of the 10 passes counted as "after wrong requests". Most of those were agents probing `/openapi.json`, `/swagger.json`, `/api-docs` and `/health` before reading the docs: a habit, not a mistake the docs caused.

Two setup snags too. Next.js keeps keys in `.env.local`, which Shakedown doesn't read, and doctor's hint didn't say so. `shakedown init` also appended `.env` to a `.gitignore` that already had `.env*`.

## Decision

**1. Report the tasks the docs couldn't support.** A task idea rejected at the prove stage is evidence: the writer followed the docs and the product refused. `check.json` gets `unproved`: each task's title, docs pages, the fact it hinged on, and the first request the product refused in its last proof run (method, endpoint with ids as `{id}`, status, error code and message). The CLI, the Action comment and the dashboard list them under "Tasks the docs couldn't support". They aren't in the score, because no agent ran them. The statuses counted are 400, 404, 405, 406, 412, 415, 422 and 428. 401 and 403 are left out (the writer's key setup), and so are 409 and 429 (the server's state).

**2. Spec probes don't lower the score.** A refused `GET` or `HEAD` to a well-known discovery path is a probe: an OpenAPI or Swagger file, `/api-docs`, `/health`, `/status`, a bare API root like `/api/v1`, or `/.well-known/…`. Probes leave `failed` and `failedBeforeFirstHit`. A new count, `http.specProbes`, feeds a tip instead: agents looked for a spec and found none, so publishing one would save them the search.

**3. Errors a pass recovered from become docs-gap findings.** In a passing run, a 4xx on a method and endpoint that later succeeded becomes a rule classification: category `docs_gap`, rule `recovered_error`, medium confidence. The finding goes on the docs page read before the error that names the endpoint's path most. The root cause quotes the API's error. The statuses counted are 400, 405, 406, 412, 415, 422 and 428. 404 is left out (a guessed id), as are 409 and 429 (state) and 401 and 403 (keys, or whose resource it is). A pass that worked around wrong docs (ADR 0078) adds none, because it already has the stronger finding. The score is unchanged: such a pass already counted 0.75.

**4. Fixes for those findings are measured on clean passes.** As with ADR 0078, the runs already passed. So the experiment's measure is `pass_without_recovered_error`: a run counts only if it didn't hit the same `METHOD endpoint` errors. The fixer is told what the API's error taught, and asked to state it on the page up front.

**5. Setup.** When a missing key is in `.env.local`, `.env.development.local` or `.env.development`, doctor and every command name the file and say Shakedown reads only `.env`. The value is never read out. `init` treats a prefix pattern (`.env*`) as ignoring `.env`, and a later `!.env` as un-ignoring it, as git does.

The score line says how passes were counted: "10 passed: 1 cleanly, 9 after a wrong request first (each counts 3/4)". The old "(counted 3/4)" read as if the whole score were scaled.

## Options considered

| Option | Why not |
|---|---|
| Run agents on unproved tasks anyway | They'd fail for the same reason, at agent prices, and the reference solution already showed it. |
| Count unproved tasks as failures in the score | No agent ran them. The score would mix "the docs misled the writer" with "the docs misled agents". |
| Drop 0.75 credit for passes with spec probes, keep it for others | That is what this does, via `failedRequest`. |
| A model judges which 4xx the docs should have prevented | A model call per pass, and not repeatable. Statuses that mean "your request was malformed" are a good enough rule. |
| Count 404 as recovered | In the pilot, most 404s were guessed ids or paths. 404 stays in "guessed first" credit, with no finding. |

## Consequences

- **Scores rise for checks whose agents probe for specs.** The changeset says so.
- **A passing run can now produce two kinds of finding:** worked around (0078) and recovered error (this one). They join failed runs' findings on the same page, since they share category and page.
- **Recovered-error findings can be noise** when an API's error is part of a normal flow (`412` on a stale ETag in a retry loop). They're medium confidence and quote the error, so a person can judge.
- **Pagination mistakes still need a task that pages.** Hand-written tasks cover that.
