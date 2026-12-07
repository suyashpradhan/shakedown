# 0009. Versioning and changelogs with Changesets, one fixed version

- Status: accepted
- Date: 2026-12-03

## Context

Four packages are published to npm (`schemas`, `runner`, `core`, `cli`; ADR 0005). They depend on each other, and we'll release often: daily improvements after 20 December. Each release needs correct version bumps, updated internal dependency ranges and a changelog a user can read. The npm API is semver-stable from v0.1.0.

## Options

**Tool**
1. **Changesets.** Each PR adds a small Markdown file saying which packages change and how (patch/minor/major) plus a human-written summary. At release time, `changeset version` applies them.
2. **semantic-release / release-please.** Derive versions from conventional commit messages. Less manual work, but the changelog is only as good as the commit subjects, and monorepo support is weaker or more complex.
3. **By hand.** Error-prone across four packages.

**Version strategy**
1. **Independent versions.** Each package bumps only when it changes.
2. **Fixed group.** All four always share one version number.

## Decision

**Changesets 3.0.3**, pinned. We chose it over 3.1.0, released six days earlier. All four published packages form a **fixed group**.

`.changeset/config.json`:

| Option | Value | Why |
|---|---|---|
| `fixed` | the four published packages, listed by name | One version everywhere. Listed by name rather than `@shakedownhq/*` so the private dashboard isn't swept in |
| `access` | `public` | Scoped packages (`@shakedownhq/…`) are private on npm unless published as public |
| `privatePackages` | `version: false, tag: false` | The dashboard is bundled into the CLI; it never gets its own version or tag |
| `updateInternalDependencies` | `patch` (default) | Any bump to a dependency updates the ranges that point at it |
| `format` | `false` | The `auto` default only knows Prettier, oxfmt and Deno, not Biome. We turn it off rather than let it guess |
| `commit` | `false` | Releases are committed deliberately, never automatically |
| `changelog` | the built-in generator | The GitHub-linked generator needs another package and a token; we revisit at release (Phase 6) |

Scripts: `pnpm changeset` (add one), `pnpm version-packages` (apply them).

## Consequences

- A user can read one number: `@shakedownhq/cli@0.4.2` works with `@shakedownhq/core@0.4.2`. Bug reports say "version X" without a compatibility matrix.
- Packages that didn't change still get version bumps. That's a small, honest cost for a project of this size, and a common choice in multi-package projects.
- Verified in a scratch copy of the repo: a `minor` changeset on `core` alone bumped all four packages to `0.1.0`, left the dashboard at `0.0.0`, wrote a `CHANGELOG.md` per package and deleted the changeset. `pnpm pack` then rewrote `workspace:*` to exact `0.1.0` dependency versions.
- `changeset status` needs a `main` branch with history to compare against. It fails until `main` has its first commit (when Phase 0 merges). CI will run it on PRs after that.
- Changesets doesn't enforce Conventional Commits; we keep both. Commits are for developers, changesets for users.
- Publishing (`changeset publish`, npm provenance, tokens) is configured in Phase 6: see [ADR 0065](0065-release-workflow.md). The built-in changelog was kept there.
