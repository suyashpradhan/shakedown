---
"@shakedownhq/shakedown": minor
"@shakedownhq/core": minor
"@shakedownhq/cli": minor
"@shakedownhq/schemas": minor
---

`shakedown check` reports the tasks it couldn't prove from the docs, under "Tasks the docs couldn't support", with the request the API refused and its error. Before, they were dropped, and a docs mistake bad enough to break the task writer's own solution showed only as "6 of 8 tasks written".

A pass that got a request right only after the API's error said what was missing (a header, an amount in cents) is now a docs-gap finding on the page that covers the endpoint. Its fix is measured on passes that no longer hit the error.

**Scores can rise:** refused requests to `/openapi.json`, `/swagger.json`, `/api-docs`, `/health` or a bare `/api/v1` no longer count as wrong requests. Agents probe these before reading the docs. The check notes the probes as a tip to publish a spec.

`shakedown doctor` says when a missing key is in `.env.local`, which Next.js reads and Shakedown doesn't. `shakedown init` no longer adds `.env` to a `.gitignore` that has `.env*`.
