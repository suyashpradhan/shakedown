---
"@shakedownhq/shakedown": patch
"@shakedownhq/core": patch
---

When a check's agents spend their share of the budget, the stop message now names the budget you set, such as "the agents' $0.045 share of the $0.05 budget is spent". It also no longer says "Not starting more runs" when the budget runs out on the last run, since there was nothing left to start.
