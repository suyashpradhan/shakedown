# 0062. Publish under the `@shakedownhq` npm scope

- Status: accepted
- Date: 2026-12-06
- Replaces the package names in: [ADR 0009](0009-versioning-with-changesets.md) and every ADR before this one

## Context

Every package was named `@shakedown-dev/…` from Phase 0, but nothing had been published. Checking npm before the release showed:

- **Someone else owns the `@shakedown-dev` scope.** Another npm account owns it, and has published `@shakedown-dev/cli` (versions 0.1.0 to 0.2.4, first published October 2026). We can't publish there.
- **`shakedown` is taken too.** The unscoped package exists, last changed in 2022.

Keeping the old names would be worse than unpublishable. A user typing `npx @shakedown-dev/cli` from our docs would run that other account's code.

## Decision

The user chose the `@shakedownhq` scope. The packages are `@shakedownhq/schemas`, `/runner`, `/core` and `/cli` (plus the private `/dashboard`), and the install line will be `npx @shakedownhq/cli check <url>`.

- **The rename covers everything, the old ADRs and the learning log included.** Those docs describe the code as it is. This ADR keeps the history.
- **A test keeps it that way.** `package-names.test.ts` checks:
  - each package is named `@shakedownhq/<its folder>`;
  - the Changesets version group lists exactly the published packages;
  - no dependency uses another `@shakedown…` scope;
  - no code, docs, example, workflow or settings file names the old scope (only this ADR may).
- **The binary is still `shakedown`.** Only the package names change.

### Also fixed: `pnpm clean` left stale build files

`tsc -b --clean` deletes only what today's sources would build. A file whose source was deleted stays in `dist/`. One such file, from a source deleted on 4 December, still imported the old scope. `files: ["dist"]` would have published it. `pnpm clean` now deletes each package's `dist/` and build info (`scripts/clean.mjs`).

## Consequences

- **The user must create the free `@shakedownhq` org on npm before the first publish.** Whether the name is free is only certain then: the registry's org lookup returned "not found", which is also what a scope owned by a user account would return.
- **The share service must sync again.** Its `vendor/` copies are built from this repo; only a comment in them names a package, so nothing breaks until then.

## Alternatives considered

- **`@shakedown-ai`.** Also looked free. `hq` reads as the project's home, not a product line.
- **The unscoped `shakedown-cli`.** `npx shakedown-cli` is shorter. But core, runner and schemas would still need a scope or three more unscoped names. One scope for everything is simpler to own and to explain.
