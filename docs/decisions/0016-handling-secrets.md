# 0016. Handling secrets: names in config, values from the environment, scoped to hosts

- Status: accepted
- Date: 2026-12-03

## Context

Shakedown needs real keys: one for the model provider (OpenRouter) and often one for the product under test (a Stripe test key). The project rule is: never put real secrets in the sandbox, logs, artifacts or uploads, and never commit `.env`. The agent being tested is, by design, untrusted code following instructions from docs we don't control.

## Options

1. **Keys in the config file.** Simple, but the config is committed, so keys end up in git.
2. **Keys in the environment or `.env`; the config names them.** The common convention. Values never appear in committed files.
3. **An external secret manager** (1Password CLI, Vault). Strong, but a dependency and setup step for every user. Users can already use one to set environment variables.

## Decision

Option 2, plus three rules:

- **Each secret is scoped to hosts.** `secrets: [{ env: "STRIPE_SECRET_KEY", hosts: ["api.stripe.com"] }]`. The proxy (step 1.4) injects the real value only on requests to those hosts. The provider key is scoped to the provider's host (`openrouter.ai`).
- **Live keys are refused.** Stripe `sk_live_`, `rk_live_` and `pk_live_` keys fail with `LIVE_KEY_REFUSED` before anything runs. The pattern list grows as products are added.
- **Values live in a `Secret` object.** It holds the value in a private field (`#value`), which `JSON.stringify`, `console.log` and object spread can't see, and prints as `[secret NAME]`. Only `reveal()` returns the value. Tests break the guard on purpose: making the field public fails them.

`.env` is read with `util.parseEnv` into a plain object, not loaded into `process.env`, so child processes (Docker, the agent) don't inherit the keys by accident. Variables already set in the shell take precedence over `.env`, matching the dotenv convention: CI sets real variables and has no `.env`.

## Consequences

- A missing key is an environment problem (`MISSING_SECRET`, exit 3), reported for all variables at once.
- `.env` must sit next to the config file. One location is easier to explain than a search path.
- `Secret` prevents accidents, not intent: code can still call `reveal()`. Code review should treat every `reveal()` as a place a key leaves Shakedown; today there is none outside tests, and step 1.4 adds exactly one, in the proxy setup.
- Live-key detection is by prefix, so it only covers products we know. A product without recognizable test keys relies on the user's judgment.
