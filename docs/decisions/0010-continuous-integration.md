# 0010. Continuous integration on GitHub Actions

- Status: accepted
- Date: 2026-12-03

## Context

Every PR is reviewed before merge, and "done" includes lint, build and tests. A machine has to check that on a clean checkout, because local machines hide problems: a stale `dist/`, an unlisted dependency, a missing project reference. CI also runs code we didn't write (third-party actions) with access to the repository, so it's a supply-chain surface.

## Options

1. **GitHub Actions.** Built into the host, free for public repos, Docker available on Linux runners (needed for Phase 1 integration tests).
2. **Another CI service** (CircleCI, Buildkite). An extra account and integration for no gain here.

**Action references**
1. Major tags (`actions/checkout@v7`): convenient, but a tag can be moved to point at different code.
2. Full commit SHAs with a version comment: immutable. Upgrades are explicit edits.

## Decision

GitHub Actions, one workflow (`.github/workflows/ci.yml`) that runs on pushes to `main` and on every pull request.

| Choice | Value | Why |
|---|---|---|
| Steps | checkout → pnpm → Node → `pnpm install --frozen-lockfile` → `biome ci` → `pnpm build` → `pnpm test` | The same commands developers run, in the same order |
| `--frozen-lockfile` | on | CI fails if `package.json` and `pnpm-lock.yaml` disagree, instead of silently resolving new versions |
| Node matrix | `22.13.0` and `24` | The declared minimum (`engines`) catches use of newer APIs; 24 is the newest LTS line users may have |
| Runner | `ubuntu-24.04` | Pinned image instead of `ubuntu-latest`, so the OS doesn't change under us. Has Docker for Phase 1 |
| Action pins | full SHAs: checkout v7.0.1, pnpm/action-setup v6.1.1, setup-node v7.1.0 | Immutable references. Each was the newest release older than a few days, and I read its `action.yml` for its real inputs |
| `permissions` | `contents: read` | The automatic `GITHUB_TOKEN` gets the least access. A job that needs more asks for it |
| `persist-credentials: false` | on checkout | The token isn't left in `.git/config` for later steps to read |
| Caching | `pnpm/action-setup` with `cache: true` | It caches the pnpm store keyed on the lockfile. setup-node's automatic cache only applies to npm projects |
| Biome reporter | `--reporter=github` | Problems appear as annotations on the PR's changed lines |
| Concurrency | cancel superseded PR runs; never cancel on `main` | Saves minutes on PRs, and every merged commit still gets a complete result |
| Timeout | 15 min | A hung job fails instead of burning six hours |

## Consequences

- A PR can't look green locally and break on a clean machine without CI saying so.
- Upgrading an action is a deliberate edit of a SHA. Dependabot or Renovate can automate those PRs later.
- **Not yet verified on GitHub.** The workflow parses, and its exact commands pass on a fresh clone. It first runs for real when the branch is pushed.
- To add later:
  - A Docker integration-test job (Phase 1).
  - `changeset status` on PRs, once `main` has history (ADR 0009).
  - A release workflow with npm provenance (Phase 6).
  - Branch protection requiring this check before merge, a repository setting you turn on.
