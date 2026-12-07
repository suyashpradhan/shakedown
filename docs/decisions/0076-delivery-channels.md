# 0076. Delivery: a GitHub Action and a container image, as well as npm

- Status: proposed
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
