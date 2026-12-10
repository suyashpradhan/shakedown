# 0080. A finding lists each run once

- Status: accepted
- Date: 2026-12-10
- Fixes: [ADR 0079](0079-pilot-findings.md) (recovered errors)
- Builds on: [ADR 0039](0039-findings-by-fix-target.md) (clustering)

## Context

Re-running the ACME pilot on the published 0.2.0-rc.1 printed this finding:

```
PUT /api/v1/orders/{id} answered 428 precondition_required before agents got it right
3/2 runs of cancel-order-list-cancelled
```

Three of two runs can't be right. Before ADR 0079, each run got exactly one classification, so a finding's `runs` held one entry per run, and every count used `runs.length`. These counts include "N/M runs of task", the confidence split, the sort order, the CLI, the Action comment and the dashboard.

ADR 0079 broke that rule without saying so. A passing run gets one classification for each recovered error, and two errors can be fixed on the same docs page. One `cancel-order` run hit `422` on `POST /orders` and then `428` on `PUT /orders/{id}`. Both point to `/docs/orders`, so that run appeared twice in the same finding. The customers finding had the same problem: it said "2/2 runs of list-enterprise-customers" when only one run hit the errors.

## Decision

**Clustering puts each run in a finding at most once.** The fix is in `clusterFindings`, so every consumer gets it, not only the counts that showed the bug.

- When one run brings several classifications to a finding, the one with the earliest failure step leads: its root cause, step, confidence and source. A tie keeps the original order. The evidence keeps all of them, without duplicates.
- `rootCauses` still lists every cause from every classification, each with its run ids once. The orders finding shows both the `422` and the `428`.
- Confidence counts runs, not classifications.

## Consequences

- "N/M runs" can't exceed M again. On the ACME rc.1 check, the If-Match finding reads 2/2 and the customers finding reads 1/2 for each task.
- Recovered errors in a run are no longer each a separate line in `finding.runs`. The fixer still sees them all, because its evidence comes from the run summaries' `recoveredErrors` and the finding's `rootCauses`.
- A test in `findings.test.ts` builds the ACME case: one run with two recovered errors on one page.
