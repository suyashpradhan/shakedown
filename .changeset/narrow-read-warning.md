---
"@shakedownhq/cli": patch
"@shakedownhq/core": patch
---

Say when a check read only one or two docs pages because the start URL was a single page, and name the URL to start from instead. `doctor` no longer says "all checks passed" under a warning; "1 page" instead of "1 pages"; task titles print once; no "Analyzing failures" line when no run failed. The `analyzing` check event now carries `failedRuns`.
