# 0065. Release with a version pull request, an approval, and trusted publishing

- Status: accepted
- Date: 2026-12-07
- Builds on: [ADR 0009](0009-versioning-with-changesets.md) (Changesets, one fixed version), [ADR 0064](0064-packaging-and-pack-test.md) (the pack test)
- How-to: [releasing.md](../releasing.md)

## Context

ADR 0009 left publishing to this phase. The spec asks for npm publishing with provenance and no long-lived token. What we found before deciding:

- **npm trusted publishing** swaps a short-lived GitHub Actions identity token for a publish token, and adds provenance on its own for a public package from a public repository. It needs npm 11.5.1 or later (or pnpm 12, which does the exchange itself), `id-token: write`, and a GitHub-hosted runner.
- **A trusted publisher can only be added to a package that already exists.** It's set on the package's settings page, which a package only has once it's published. Requests to npm for an OIDC-only first publish are still open (npm/cli#8544, npm/documentation#1926), and GitHub's community forum describes the same problem. So the first version can't come from CI.
- **A trusted publisher expires** if it hasn't published within 2 days of being added.
- **Changesets 3** can pack the release (`changeset pack --out-dir`, which also writes each tarball's sha256 to `publish-plan.json`) and publish those exact files later (`changeset publish --from-pack-dir`). It publishes through `pnpm publish`. It doesn't check the sha256 again when publishing.
- **Recent npm supply-chain attacks** ran code in CI jobs that held publish credentials: install scripts, poisoned caches, a build step. The job that can get a publish token should run as little as possible.

## Decision

The user chose:

- a version pull request opened by `changesets/action`;
- a GitHub approval before each publish;
- publishing the first version by hand;
- keeping the built-in changelog.

The user also approved three new pinned actions: `changesets/action` v2.1.2, `actions/upload-artifact` v7.0.2 and `actions/download-artifact` v8.0.2.

`.github/workflows/release.yml` runs on every push to main, one run at a time, never cancelled. It has three jobs, and nothing is granted by default:

| Job | Runs when | May | Does |
|---|---|---|---|
| `version` | always | write contents and pull requests | Opens or updates the "chore: version packages" pull request while changesets are waiting; with none, does nothing |
| `pack` | no changesets are waiting | read contents | Installs, builds, runs `changeset pack`, then `release-check` decides whether a release exists. If one does, runs the pack test on the packed files and uploads them |
| `publish` | `pack` found a release | write contents, request an id token; only after a maintainer approves the `npm` environment | Installs with `--ignore-scripts`, downloads the files, checks them again, then runs `changeset publish --from-pack-dir`, which publishes, tags and makes GitHub releases |

- **What's published is what was tested.** The pack test runs on the files `changeset pack` made (`pack-test.mjs --from`). The publish job runs no build and no install scripts, and publishes those same files.
- **`scripts/release-check.mjs` checks the files in both jobs:**
  - every published package is there, and nothing else;
  - all are at the repo's one version;
  - each tarball's sha256 matches the plan;
  - the name and version inside each tarball match the plan;
  - no path leads outside the folder.

  It publishes nothing at 0.0.0, so the workflow can't take the first release.
- **No dependency cache in any release job.** A poisoned cache could change what's built or run.
- **The approval is a GitHub environment.** `npm` requires the maintainer's approval and only allows `main`. Each package's trusted publisher names `release.yml` and environment `npm`, so npm accepts the token only from that job.
- **The first version is published by hand.** `pnpm release:first` does everything but publish: it refuses at 0.0.0 or if a package is already on npm, then builds from clean, packs, checks and tests the files, and prints four `npm publish <file>` commands for the maintainer to run with 2FA. The trusted publishers are added just before the next version pull request merges, because they expire after 2 days unused.
- **A test keeps the rules:** `release-workflow.test.ts`. It parses the workflow and checks:
  - the trigger, permissions per job and the environment;
  - actions pinned to full SHAs and no caches;
  - no build or install scripts in the publish job;
  - the order of pack, test, upload, download, check and publish.

  It also runs `release-check.mjs` on made-up repos and pack folders.

## Consequences

- **Each release needs one click from the maintainer,** in GitHub, after merging the version pull request.
- **The first version, 0.1.0, has no provenance.** Every later one does.
- **The version pull request gets no CI run.** GitHub doesn't start workflows for pull requests opened with the workflow token. It only changes versions and changelogs, and `pack` builds and tests everything again after the merge. A GitHub App token would fix this, at the cost of another secret to manage.
- **The maintainer must do four one-time setups**, listed in releasing.md:
  - the GitHub setting that lets Actions create pull requests;
  - the `npm` environment;
  - the npm organization and the first publish;
  - the trusted publishers, with "disallow tokens".
- **Seen working locally:**
  - versioning to 0.1.0 in a scratch worktree;
  - `changeset pack`, `release-check` and `pack-test --from` on the packed files;
  - `changeset publish --from-pack-dir` against a fake local registry, which received exactly the four tested tarballs (matching sha256), in dependency order, and the four git tags and Changesets output were made;
  - `pnpm release:first` up to the printed commands.
- **Not yet seen:** the workflow on GitHub, the OIDC exchange with npm, the provenance, the GitHub releases. These first happen at the first CI release.

## Alternatives considered

- **Tag-push releases without the action.** Fewer permissions and no third-party action, but more steps by hand and no automatic GitHub releases.
- **npm staged publishing** (`npm stage publish`, approved on npmjs.com with 2FA). Stronger: a stolen GitHub account alone can't publish. But Changesets publishes with `pnpm publish`, so it would need a custom publish script, and tags and releases would come before the version is live. Worth revisiting if the project gets more maintainers.
- **One job that builds, tests and publishes.** Simpler, with no artifact actions, but every build tool and install script would run in a job that can get a publish token.
- **A placeholder first version** to get provenance on 0.1.0. That leaves a junk version on the registry for good.
- **`@changesets/changelog-github`.** It links each entry to its pull request and author, but adds a dependency and needs a token at version time. The built-in changelog is enough for now.
