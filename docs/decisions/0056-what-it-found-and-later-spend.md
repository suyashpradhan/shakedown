# 0056. "What it found" on the Overview, and spend after `check`

- Status: accepted
- Date: 2026-12-06
- Builds on: [ADR 0051](0051-dashboard-shell.md) (Overview), [ADR 0053](0053-findings-fixes-experiments-pages.md) (Findings, Fixes, Experiments), [ADR 0044](0044-agents-file-for-unread-docs.md) (runs left unclassified when the budget runs out)

## Context

Step 4.9 walked through the dashboard as a stranger would, on the real Entur check (`20261204-182216-developer-entur-org-64a5`). Four things got in the way:

1. **The Overview didn't say what the check found.** It showed the score, pass rates and cost. The findings, the four fixes and the +40 point lift were three tabs away. Shakedown's point is "why agents fail, what to change, and whether it helped", and the first page didn't show it.
2. **The cost was too low.** `check.json` records only what `check` itself spent: $0.90. `shakedown fix` and `shakedown verify` were run on their own afterwards and spent $1.08 more. They write `fixes.json` and `experiments.json`, but never touch `check.json`. The page said $0.90 for a check that cost $1.99.
3. **The Findings page overcounted.** It said "4 findings from 36 failed runs". 22 of those runs weren't classified, because the classifier's budget ran out (ADR 0044). The findings explain 14 runs, and nothing said that 22 were unexplained.
4. **`!` and `?` in the run counts had no legend**, only a tooltip.

## Decision

### A "What it found" panel on the Overview

It sits under the score and the trend, and has four parts:
- **The top 3 findings**, in the analysis's ranking, each linked to its card on Findings with its run count.
- **A count line:** how many findings, fixes written (proposed, not rejected or skipped) and fixes measured. A measurement only counts if it was of the fix as it is now. Each count links to its page.
- **The best measured fix:** the largest lift, linked to its experiment. It says "inconclusive: could be chance", or "it made things worse", when the outcome was one of those.
- **The next command** for the first stage that's left:
  - `analyze` when nothing was analysed and some run failed;
  - `analyze --budget 2` when some failed runs weren't classified;
  - `fix --check` when a finding has no fix record;
  - `verify --check` when a fix that re-running can test hasn't been measured, or was measured as an earlier version.

All of it is computed in `model/summary.ts` (`foundSummary`), so the page only renders it.

### Spend after `check`, from the files' own costs

The cost panel keeps `check.json`'s stages and total. Under them it adds "Spent later, by analyze, fix or verify on their own", one line per stage, then **All spending**.

What counts as later (`laterCosts`) for each stage:
- **Analysis:** when `analysis.json`'s cost differs from `check.json`'s `costUsd.analysis`, the analysis was run again, and all of its cost is new.
- **Fixes and experiments:** what the records add up to beyond `check.json`'s `costUsd.fixes` or `costUsd.verify`, never below zero.

The first design compared timestamps with `check.endedAt`. That's wrong: `check` stamps `endedAt` when the agents finish, before its own analysis, fixes and experiments run. So everything `check` did would have counted twice. Comparing against the costs `check.json` recorded for each stage avoids that.

### Findings counts the runs it classified

The intro reads "N findings from M classified failed runs". When some weren't classified, it adds "K more failed runs weren't classified, so no finding covers them", gives the distinct reasons from `analysis.json`, and gives the command to try again with a bigger budget.

### A legend under every table of run counts

"✓ passed · ✗ failed · ! stopped early (time, step or spend limit) · ? Shakedown's own error, not counted" sits on the Overview and Tasks pages. The tooltips use the same words.

## Alternatives considered

- **Write the later spend into `check.json` from `analyze`, `fix` and `verify`.** That would make the total exact. But a later command would have to rewrite a file it doesn't own, and the dashboard would still be wrong for checks saved before the change. Deriving it in the dashboard fixes old checks too. A durable spend log can come later if the estimate isn't good enough.
- **Link to Findings from the Overview without showing findings.** That's one more click, and the page still wouldn't answer "what's wrong?".
- **Every finding on the Overview.** Real checks have 4 to 10. Three is enough to show what's wrong; the rest are one click away.

## Consequences

- When a fix is written again, its record is replaced, and the earlier cost disappears from `fixes.json`. So the later spend for fixes and experiments is an estimate. It can only be too low, never too high, and it's never negative. A test covers that.
- If an analysis run again happened to cost exactly what the first one did, it wouldn't be counted as later spend. A cached re-run costs $0, so it differs.
- `analyze --budget 2` is a suggestion, not a calculation. The default is 1, and doubling it is a reasonable next try.
