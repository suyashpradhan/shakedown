# 0083. A key the API rejects is the project's, said by rule

- Status: accepted
- Date: 2026-12-11
- Builds on: [ADR 0038](0038-failure-classifier.md) (rules first, then the classifier)

## Context

In the ACME pilot's edge scenarios I ran a committed task with a wrong `ACME_API_KEY` in `.env`. The run was kept out of the score, which is right. But the classifier model explained it like this:

```
environment · Shakedown's setup (model)
The ACME_API_KEY in the sandbox is a placeholder value (`acme_test_shakedown...Placeholder...`), so the API rejected every authenticated request with 401 invalid_api_key.
```

That's wrong, and it sends the user the wrong way:
- **The placeholder is by design.** The agent never sees a real key, and Shakedown's proxy swaps the real value in on the way out ([ADR 0016](0016-handling-secrets.md), [ADR 0018](0018-recording-proxy.md)). The model didn't know that, so it blamed what it saw.
- **The label blamed Shakedown.** "Shakedown's setup" and "No fix: Shakedown's sandbox or network caused it" tell the user the tool is broken, when the key in their `.env` is wrong.

The proxy records on each request whether it swapped a key's real value in (`secrets.swapped`). So code can see that the real key was sent and refused. No model is needed.

## Decision

**A new rule, `rejected_key`, classifies the run as `environment`.** It fires for a configured key when all three of these hold, for requests to the task's hosts:

1. The real value was sent (`secrets.swapped`).
2. The host answered 401, and every 401 says the key is invalid: `invalid`, `not valid`, `unknown`, `revoked`, `expired`, `incorrect`. None of them says the key is `missing`, `required`, malformed or in the wrong header or scheme.
3. No request carrying the key got a 2xx.

The rule is narrow on purpose (ADR 0038). If the docs show the wrong header or scheme, the API usually answers "missing" or malformed, the rule stays quiet, and the model decides whether the docs are at fault. If the key worked on any request, it's not the key.

Its cause names the host, the key and the API's own answer, and says what to do:

```
localhost rejected the real ACME_API_KEY: 7 requests that carried it got 401 invalid_api_key: "The API key is not valid."
… Check the value of ACME_API_KEY in .env or your shell, and that it's a key for this server. If the key is right, the docs may describe how to send it wrongly.
```

Three more changes go with it:
- **The finding's target reads "the project's key (rejected_key)"**, in the CLI and the dashboard, not "Shakedown's setup".
- **Its no-fix reason** is "the API rejected the project's key, not the docs: check its value in .env".
- **The classifier's instructions now say placeholders are by design and never the cause.** A rejected real key is the key's value or docs that show how to send it wrongly. That covers APIs whose 401 wording the rule doesn't match.

## Consequences

- Replaying the pilot's wrong-key run through the rules gives `rejected_key`, with the text above. The read-only run is unchanged: no rule, and the model explains it correctly.
- 403 is left out. It often means the key is right but lacks a permission, which docs can cause.
- Changing the classifier's instructions changes its cache key, so the next analysis of an old check calls the model again.
