---
"@shakedownhq/schemas": minor
"@shakedownhq/runner": minor
"@shakedownhq/core": minor
"@shakedownhq/cli": minor
---

Keys are read-only by default. A secret's hosts now accept only `GET`, `HEAD` and `OPTIONS` unless the config sets `methods` on it; anything else is refused by the proxy with a 403 that says why, and never reaches the API. **Breaking:** if a key needs to write (a sandbox or test-mode key, like the Stripe example), add `methods: "any"`, or list the methods, e.g. `["GET", "POST"]` for a GraphQL API. `doctor` shows each key's access, and the task writer only writes read tasks for read-only keys. See ADR 0069.
