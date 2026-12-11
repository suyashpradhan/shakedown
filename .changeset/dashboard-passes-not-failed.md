---
"@shakedownhq/shakedown": patch
"@shakedownhq/core": patch
"@shakedownhq/cli": patch
---

The dashboard no longer calls runs "failed" that passed after wrong requests. Findings now say "2 of 2 runs passed after wrong requests", and the page opens with the failed and passed runs it explains, each counted once. Compare's "Runs by cause" counts each run once. A computed budget in a stop reason reads "$0.0292", not "$0.029166666666666664".
