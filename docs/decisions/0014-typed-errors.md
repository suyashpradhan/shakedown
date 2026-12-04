# 0014. Typed errors: `ShakedownError` with a code, a category and a hint

- Status: accepted
- Date: 2026-12-03
- Amends: [0005](0005-package-layout-and-dependency-direction.md), whose `schemas` package held only schemas and types; it now also holds the error type

## Context

The exit-code contract (ADR 0008) says code 2 means "fix your input", 3 means "fix your machine" and 70 means "a bug in Shakedown". To choose the right code, the CLI must know what kind of failure occurred. Matching on message text is fragile, and a generic `Error` carries no such information. Errors are raised in `runner` (Docker isn't running), in `core` (invalid config) and in `schemas` (validation), and only `cli` decides exit codes.

## Options

1. **A `ShakedownError` class with a stable code.** Each code belongs to one category (`usage`, `config`, `environment`, `internal`). The CLI maps categories to exit codes.
2. **A class per error** (`ConfigError`, `DockerError`, …). Familiar, but each new error needs a class, and the CLI's mapping grows with every class.
3. **Result types** (`{ ok: false, error }`) everywhere instead of throwing. Explicit, but every call site must unwrap, and most failures simply need to reach the CLI.

## Decision

Option 1.

- `ERROR_CODES` maps each code (`INVALID_CONFIG`, `DOCKER_UNAVAILABLE`, …) to its category. The constructor takes only the code and looks up the category, so the two can never disagree. A misspelled code is a compile error.
- Errors carry a `hint` (one sentence: what to do next) and a `cause` (the original error, for debugging).
- `parseOrThrow(schema, input, { code, source })` turns a zod failure into a `ShakedownError` that lists every problem with its path.
- The CLI has one function, `exitCodeFor(category)`, with an exhaustive `switch`. Adding a category without choosing its exit code fails the build.
- The CLI prints `error [CODE]: message` and `hint: …` to stderr. An error in the `internal` category is printed like any other bug, with the stack and the issues link, and exits 70.
- Anything thrown that is not a `ShakedownError` is a bug: `bin.ts` reports it and exits 70, as before.

**Where it lives:** in `@shakedown-dev/schemas`, not `core`. Dependencies point `schemas ◄ runner ◄ core` (ADR 0005), so `runner` can't import from `core`, yet `runner` must raise `DOCKER_UNAVAILABLE`. `schemas` is the one package everything depends on, and the error class uses no Node APIs, so it stays browser-safe. `core` re-exports it like everything else in `schemas`.

## Consequences

- Error codes become public API once released. Scripts and docs may match on them, so a released code is never renamed; new codes are added as features need them.
- `instanceof ShakedownError` would fail if two copies of `schemas` were installed. pnpm's workspace linking and the fixed version group (ADR 0009) keep it to one copy.
- Exceptions are still exceptions: a function's signature doesn't show which codes it can throw. Each function documents the codes it raises.
