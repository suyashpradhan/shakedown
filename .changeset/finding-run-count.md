---
"@shakedownhq/shakedown": patch
"@shakedownhq/core": patch
---

A finding counts each run once. A passing run that hit two API errors fixed on the same docs page was counted twice, so a finding could say "3/2 runs". Its earliest error now leads, and every error is still listed in the finding's root causes.
