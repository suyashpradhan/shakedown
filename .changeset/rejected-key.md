---
"@shakedownhq/shakedown": patch
"@shakedownhq/core": patch
"@shakedownhq/cli": patch
---

A run whose API rejected the real key ("401 invalid_api_key", and no request with the key succeeded) is explained by a rule, `rejected_key`: "localhost rejected the real ACME_API_KEY … Check the value of ACME_API_KEY in .env". It used to be blamed on the placeholder the agent sees by design, as "Shakedown's setup".
