---
"@shakedownhq/shakedown": patch
"@shakedownhq/core": patch
---

The spend limit counts model calls in flight. Calls that ran at the same time could each pass the limit: a check with `--budget 0.03` spent $0.148 and reported $0.0575. Now a call that wouldn't fit beside the calls in flight waits for them, the total passes the limit by at most one call, and the error states the whole spend.
