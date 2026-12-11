# 0084. Findings explain passes too, so the dashboard counts runs by how they ended

- Status: accepted
- Date: 2026-12-11
- Changes: the Findings and Compare pages ([ADR 0053](0053-findings-fixes-experiments-pages.md), [ADR 0054](0054-compare-and-keyboard.md))

## Context

Since [ADR 0078](0078-passes-that-worked-around-the-docs.md) and [ADR 0079](0079-pilot-findings.md), a finding can explain a run that **passed**: one that worked around wrong docs, or one that hit the API's error and then got it right. The dashboard still spoke as if every run in a finding had failed. In the ACME pilot's walkthrough, on a check where all 8 runs passed:

- **Findings, per task:** "Change the quantity on an existing order (2 of 2 runs failed)". Overview said 100%.
- **Findings, first line:** "5 findings from 0 classified failed runs". True, since nothing failed, but it reads as if the findings came from nowhere.
- **Compare:** "Failed runs by cause: Docs gap 9". It also added up each finding's runs, so a run in two findings of one cause counted twice. The check had 8 runs.

Two smaller things on the same pages:

- **Experiments:** "the total budget of $0.029166666666666664 is spent". An experiment's budget is a computed share of the total, and the stop reason printed it unrounded. The CLI prints the same text.
- **Tasks:** "Passed without docs: 2: the model may already know this API". ACME's API is private, so no model knows it. The runs show the agent worked it out by probing the API.

## Decision

- **A finding's runs are described by how they ended,** using the check's own run status:
  - "2 of 2 runs failed";
  - "2 of 2 runs passed after wrong requests";
  - "1 of 2 runs failed, 1 passed after wrong requests".

  A `docs_contradict_code` finding keeps "passed by working around the docs".
- **The Findings page opens with the runs explained,** each counted once: "5 findings explaining 7 runs that passed after wrong requests". The failed part is left out when it's zero and passes are present.
- **Compare's panel is "Runs by cause",** with a line saying it counts runs that failed and runs that passed only after wrong requests. Each run counts once per cause.
- **Budgets in the stop reason are rounded** to at most four decimals, with no trailing zeros: $0.0292, $0.5.
- **"Passed without docs"** now reads "it may know this API, or worked it out from the API's answers".

The finding's stored `failedRuns` field keeps its name. It's in the published schema, and the CLI already prints it neutrally ("2/2 runs of task").

## Consequences

- The dashboard no longer contradicts its own pass rate.
- The counts come from `check.runs`, so a stored analysis from rc.1 shows the corrected wording without being re-analysed. Its double counts within a finding ([ADR 0080](0080-one-entry-per-run-in-a-finding.md)) stay until `shakedown analyze` runs again.
- The new tests cover a finding with a failed run and a pass, one with a pass only, a run in two findings, and a computed budget. A break check undid each fix and a test caught each one.
