# 0076. Delivery: a GitHub Action and a container image, as well as npm

- Status: accepted
- Date: 2026-12-07
- Builds on: [ADR 0017](0017-docker-through-the-cli.md) (Docker through the CLI), [ADR 0065](0065-release-workflow.md) (the release workflow), [ADR 0073](0073-one-public-package.md) (one public package)

## Context

Today Shakedown is used one way: Node 22.18 or later, then `npx` or `npm install`. That's natural for JavaScript teams and a hurdle for everyone else. A Python or Go team would install Node only to run us. Shakedown also needs a container engine for its sandbox, so every user already has Docker or a compatible engine.

How docs teams work matters as much as what they have installed. Docs change in pull requests, often with a preview deploy (Vercel, Netlify, Mintlify, ReadMe). The moment to catch a docs regression is that pull request, before the change is published.

## Options

| Channel | Needs on the user's side | Effort for us |
|---|---|---|
| npm (`npx`, `npm install`) | Node and Docker | Done |
| **GitHub Action** | Nothing: GitHub's hosted runners have Docker | Small: a workflow wrapper around the CLI |
| **Container image** (`ghcr.io/…/shakedown`) | Docker only | Medium: Shakedown starts its sandboxes from inside a container |
| Standalone binary (Homebrew, a curl install script) | Docker | Large: packaging Node into a binary per platform |
| Hosted service | A browser | A phase of its own, and it would hold users' API keys |

## Decision

Build the GitHub Action and the container image. npm stays. The binary and the hosted service wait.

**The GitHub Action**, `shakedownhq/check`:

```yaml
- uses: shakedownhq/check@v1
  with:
    url: ${{ steps.preview.outputs.url }}   # the docs preview deploy
    tasks-dir: shakedown/tasks              # committed tasks, run like tests
    budget: 5
  env:
    OPENROUTER_API_KEY: ${{ secrets.OPENROUTER_API_KEY }}
```

- It runs the published package. No language setup is needed in the user's workflow.
- **It comments on the pull request:** the score, the change against the base branch's last result, the top findings with their pages, and tested fixes. The comment updates in place on new commits.
- **It fails the check only if the user asks** (`fail-below: 70`, or `fail-on-drop: 10` points). A docs PR shouldn't go red because a model had a bad day.
- **Secrets come from GitHub secrets,** so the key-handling rules (ADR 0016) are unchanged: real values stay with the proxy, and the sandbox only sees placeholders.

**The container image**, built and pushed by the release workflow next to the npm packages, same version:

```bash
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v "$PWD:/work" -w /work \
  --env-file .env ghcr.io/shakedownhq/shakedown check https://docs.example.com/
```

- It needs no Node on the host. Shakedown in the container talks to the host's engine through the socket. Files reach the sandboxes through `docker cp` and image build contexts sent from the client, with no host bind mounts (verified in the code). So paths inside the container don't have to match the host's. This is tested before it ships, on Docker Desktop and a Linux engine.
- **Mounting the Docker socket gives the container control of the host's engine.** That's the same power the `docker` command already has, and the docs say it plainly. The image is ours, pinned by version and digest, and the release workflow signs it.

## Consequences

- **A team in any language can run Shakedown:** in CI with one `uses:` line, or locally with Docker alone.
- **The Action is where docs regressions get caught,** which is the workflow that makes Shakedown part of a docs team's routine instead of a one-off audit. The Material UI example in [what-is-shakedown.md](../what-is-shakedown.md) is this flow.
- **Two more things to release:** the image (versioned with the packages, in the same workflow) and the Action (tagged `v1`, moved on each compatible release).
- Other CI systems (GitLab, CircleCI, Buildkite) use the container image directly. The docs show a GitLab example. Native integrations wait until someone asks.
- The binary and hosted channels stay open. Neither changes the CLI or the config, so they can come later without breaking anything.

## As built (step 8.4)

- **Names.** The Action lives in this repository, in `action/`, and is used as `suyashpradhan/shakedown/action@v0`. The `shakedownhq` GitHub organization isn't ours, and a 0.x package gets a `v0` tag, which the release workflow moves on each release.
- **`check --tasks-dir [path]`** is the new input to the existing pipeline. Committed tasks are pointed at the checked URL's origin, keeping paths (target URLs, cited pages and the prompt text), and copied into the check's `tasks/` folder as they ran. No model call happens before the agents. The docs are still read, so findings and fixes can cite and patch pages. Generation is recorded with model `committed` and cost 0. The analysis, fixes, experiments and report read the copies unchanged.
- **The Action** is a composite action: setup-node (pinned by SHA), then `install.sh`, which uses the npm version if it's published, else builds Shakedown from the Action's own checkout. `baseline.sh` downloads the base branch's newest `shakedown-baseline` artifact with the run's token (`actions: read`). `check.sh` runs `check --tasks-dir --json`. `comment.mjs` writes the comment and the job summary. A push uploads the result as the next baseline, and every run uploads the check's folder.
- **The comment** is found again by a hidden marker and edited with `PATCH`. A hidden data line stores the commit's score, pass rate and SHA, so the next commit shows a "previous commit" row with nothing else stored. It shows the score and its change against the base branch, a table (this commit, base branch, previous commit), tasks, findings with their pages, and tested fixes with their lift and diff.
- **Failing** happens only on `fail-below` or `fail-on-drop`. A failed check (`ok: false`) fails the step even when Shakedown's exit code is 0.
- **Tests.** Comment rendering; the fail rules; against a stand-in GitHub API on localhost, a POST and then a PATCH of the same comment, with the previous commit read back; `check.sh`'s arguments and exit codes with a stand-in `shakedown`; and `action.yml` checks: actions pinned by SHA, and every `INPUT_*` a script reads passed through `env:`. Five break-and-restore checks.
- **Real proof** in [suyashpradhan/shakedown-demo-docs](https://github.com/suyashpradhan/shakedown-demo-docs), a small component library with committed tasks: a push to main saved the baseline (score 100, $0.013), and pull request #1 got the comment on its first commit and the same comment updated on its second.
- **Not done:** a separate Marketplace repository; reading a preview URL from deploy providers automatically.

## As built (step 8.5)

- **The image** is `ghcr.io/suyashpradhan/shakedown`, built from `container/Dockerfile`: Node 22 (the sandbox's pinned base) with `pnpm deploy --prod`'s copy of the public package, plus the `docker` client from the pinned `docker:cli` image. Every base is pinned by digest. It sets `SHAKEDOWN_IN_CONTAINER=1`, so an unreachable engine says to mount the socket rather than "Start Docker". About 500 MB.
- **`.dockerignore`** keeps `.env`, `node_modules`, `dist`, `.git` and `*.tsbuildinfo` out of the context. Stale build info made `tsc -b` skip packages whose `dist/` was left out.
- **Release.** After `publish`, an `image` job builds amd64 and arm64 from the same commit (arm64 emulated), pushes `:<version>` and `:latest`, and signs provenance with `actions/attest-build-provenance`. Its id token can't publish to npm, because npm's trusted publishers require the `npm` environment, which the job doesn't have. An `action-tag` job moves `v0`.
- **Tested on both engines.** Docker Desktop on macOS: `doctor` and a real `check … --tasks-dir` from the image (score 100, $0.0009), with output files owned by the user. GitHub's Ubuntu engine: CI builds the image, builds the proxy and sandbox images from inside it through the socket, and runs `doctor` (which starts a container to test reachability). A paid `check` from the image ran on a Linux runner in the demo repository.
- **The docs** (getting started, "Without Node") say plainly that whoever holds the socket can act as root on the machine, and show how to verify the image's provenance. On Linux, files are root-owned unless you pass `--user`, and local docs need `--network host`.
- **Changed from the plan:** no GitLab example. Only Docker Desktop and GitHub's runners are tested, so the docs say that instead.
