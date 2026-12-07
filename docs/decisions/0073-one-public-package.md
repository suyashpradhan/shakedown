# 0073. One public package: `@shakedownhq/shakedown`

- Status: proposed
- Date: 2026-12-07
- Builds on: [ADR 0062](0062-npm-scope.md) (the `@shakedownhq` scope), [ADR 0063](0063-programmatic-api.md) (`createShakedown`), [ADR 0064](0064-packaging-and-pack-test.md) (packaging)

## Context

Shakedown is published as four packages: `schemas`, `runner`, `core` and `cli`. A team that wants to use it (say, the Material UI docs team) has to know which to install:

- The command is in `@shakedownhq/cli`, so `npx @shakedownhq/cli check <url>`.
- The programmatic API (`createShakedown`) is in `@shakedownhq/core`.
- `schemas` and `runner` are implementation details, but they're on npm with their own READMEs.

Installing `cli` already pulls in the other three, so in practice it's one install. The problem is what people see: two names to choose between, and four packages that look like separate products.

The plain name `shakedown` on npm is taken (someone else's `0.0.0` placeholder).

## Options

1. **Keep four packages and explain them better.** No work, and the confusion stays.
2. **Merge all the source into one package.** One name, but the package boundaries that keep `schemas` free of Docker and `runner` free of models disappear. Those boundaries are enforced today by each package's dependencies.
3. **One public package that depends on the internal ones.** Users install one name, the code keeps its boundaries, and the internal packages are still published (npm needs them to install) but marked as internal.
4. **Bundle everything into one package with a bundler.** One published artifact and no internal packages on npm, but it needs a new build tool, and stack traces point into bundled files.

## Decision

Option 3.

- **`@shakedownhq/shakedown`** is the package people install. It provides:
  - the `shakedown` command (`npx @shakedownhq/shakedown check <url>`, or `npm i -D @shakedownhq/shakedown`);
  - the API: `import { createShakedown, defineConfig } from "@shakedownhq/shakedown"`;
  - the types: `import type { CheckResult } from "@shakedownhq/shakedown"`.
- It's a thin package: it re-exports `core`'s public API and runs `cli`'s binary. No logic lives in it.
- **The other four stay in the Changesets fixed group** (ADR 0009), so all five always share a version. Each one's README starts with "Internal part of Shakedown: install `@shakedownhq/shakedown` instead."
- **The docs, the README and `shakedown init`** use only the new name.
- **The old entry points keep working.** `npx @shakedownhq/cli` still runs, so 0.1.x instructions don't break, and its README points to the new name.

## Consequences

- One name to install, one name to import from, for every team and every language's CI ([ADR 0076](0076-delivery-channels.md) builds on this name).
- Library users also download the CLI's dependencies (Ink, React, Hono): a few MB. That's acceptable for a dev dependency.
- **Five packages to publish.** The new one needs its own trusted publisher on npm before its first automated release, and its first version is published by hand, like 0.1.0 was.
- **One package doesn't remove the requirements.** You still need Node 22.18 or later and a container engine. Those are delivery questions ([ADR 0076](0076-delivery-channels.md), [ADR 0072](0072-docker-compatible-engines-only.md)), not packaging ones.
- The pack test (ADR 0064) installs `@shakedownhq/shakedown` from the packed tarballs and runs it, so the facade can't ship broken.
