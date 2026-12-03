# 0012. Docker label namespace: `io.github.suyashpradhan.shakedown`

- Status: accepted
- Date: 2026-12-03 (chosen by the project owner)
- Replaces: the `dev.shakedown` prefix used in Phase 0, which assumed ownership of `shakedown.dev`

## Context

Shakedown labels every Docker network, container and volume it creates. Cleanup finds leftovers by these labels, including after a crash, so a label key that another tool also uses could make Shakedown delete that tool's resources. Docker's [key format recommendations](https://docs.docker.com/engine/manage-resources/labels/) say third-party tools should prefix keys with the reverse DNS of a domain they own, and shouldn't use a domain without its owner's permission. The project owner doesn't own `shakedown.dev`.

## Options

1. **`io.github.suyashpradhan.shakedown`.** The reverse of `suyashpradhan.github.io`, a hostname GitHub assigns to the account. It's controlled today at no cost; Maven Central accepts the same namespace as proof of ownership.
2. **Register a domain now** and use its reverse DNS. Brandable, and the hosted share pages (Phase 5) will need a domain anyway. But it costs money and the name isn't chosen yet.
3. **Keep `dev.shakedown`.** Against Docker's guideline: whoever owns `shakedown.dev` could reasonably use those keys.

## Decision

Option 1. `DOCKER_LABEL_PREFIX = "io.github.suyashpradhan.shakedown"` in `@shakedown-dev/runner`. Keys built from it look like `io.github.suyashpradhan.shakedown.run=<runId>`. It passes the existing tests for Docker's format rules (lowercase, `[a-z0-9.-]`, no `..` or `--`, namespaced, not a reserved namespace).

## Consequences

- Label keys are long. They're only ever written and read by code, so that doesn't matter.
- The namespace is tied to a personal GitHub account. If the project moves to an organization or gets its own domain, we change the constant. The only cost is that cleanup won't recognize resources labeled with the old prefix. That's harmless before release, since no user has any; after release, cleanup can match both prefixes for a version.
- No containers were ever created with `dev.shakedown`. The change lands before Phase 1 creates any.
