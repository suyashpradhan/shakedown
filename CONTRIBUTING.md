# Contributing to Shakedown

Thanks for helping. These are all useful:

- **Bug reports,** especially a docs site where Shakedown reads the docs wrongly, writes an unfair task, or explains a failure wrongly. Use the [bug form](https://github.com/suyashpradhan/shakedown/issues/new/choose); it asks for `shakedown doctor --json`.
- **Fixes and small improvements,** as pull requests.
- **Bigger changes,** such as a new agent, a new model provider or a new command. Open an issue first, so we can agree on the shape before you build it.

Security problems go through [SECURITY.md](SECURITY.md), not public issues.

## Setting up

You need:
- Node.js 22.18 or newer;
- pnpm (`npm install -g pnpm`; it switches to the version pinned in `package.json`);
- Docker, running.

```bash
git clone https://github.com/suyashpradhan/shakedown.git
```

```bash
cd shakedown && pnpm install
```

```bash
pnpm test
```

The first test run builds two Docker images (the proxy and the sandbox), which takes a few minutes. Without Docker, the tests that need it fail with `DOCKER_UNAVAILABLE`, and the rest still run. No key is needed: tests that reach real models or APIs are off unless you turn them on. The [README](README.md#development) lists every command, and those tests.

Run the CLI from source with `pnpm shakedown <command>`. For example, `pnpm shakedown doctor`.

## How the code is laid out

| Package | What's in it |
|---|---|
| `packages/schemas` | The shapes of every record (Zod), used everywhere, including the browser |
| `packages/runner` | The Docker sandbox, the recording proxy and the agent adapters |
| `packages/core` | Everything else: tasks, runs, analysis, fixes, experiments, the programmatic API |
| `packages/cli` | The `shakedown` command |
| `packages/dashboard` | The local web UI, bundled into the CLI |

[docs/architecture.md](docs/architecture.md) shows how a check flows through them. The decisions behind the design are in [docs/decisions/](docs/decisions/): read the ADR for the part you're changing.

## Making a change

- **Tests come with the change.** Test what should happen and what should fail. For a guard (a check that stops something bad), break it on purpose and make sure a test fails, then put it back.
- **TypeScript is strict.** No `any`. Errors that users can see are `ShakedownError`s with a stable code and a hint that says what to do. A test fails if a new error has no hint.
- **Every number is computed in code.** Models make judgments (a verdict, a classification, a fix); counts, rates, scores and costs come from code, so they're reproducible.
- **Keys never travel.** Tests use obviously made-up keys, such as `sk_test_fake_example`. The sandbox, run records, logs and shares must never hold a real key. Tests check each of these, so don't weaken them.
- **Docs change with the behavior,** in the same pull request: [cli.md](docs/cli.md) for commands and flags, [configuration.md](docs/configuration.md) for the config, [api.md](docs/api.md) for the library, [report-format.md](docs/report-format.md) for saved files.
- **Dependencies are pinned** to an exact version. Say why a new one is needed in the pull request. A new runtime dependency needs an ADR.
- **An ADR** (`docs/decisions/NNNN-title.md`) records a decision that's hard to reverse, adds a dependency, defines a format others rely on, or rejects an obvious alternative ([ADR 0001](docs/decisions/0001-record-architecture-decisions.md)).

Before pushing:

```bash
pnpm check && pnpm test
```

`pnpm check:fix` applies Biome's formatting and safe fixes.

## Changesets

If users would notice the change (a fix, a new flag, a change in output), add a changeset:

```bash
pnpm changeset
```

Pick the packages and the kind of change, and write a sentence or two for the changelog. Before 1.0, a breaking change to the CLI or the [documented API](docs/api.md) is a minor bump; everything else is a patch. A change only to tests, docs or CI needs none. [docs/releasing.md](docs/releasing.md) explains how changesets become a release.

## Commits and pull requests

Commit messages start with a type: `feat:`, `fix:`, `docs:`, `test:`, `refactor:` or `chore:`. Then say what changed in plain words, such as `fix: share names the .env key that broke redaction`. Small commits that each do one thing are easier to review.

CI runs on every pull request, on Node 22.18 and 24:
- Biome;
- the build;
- all tests, with Docker;
- the dashboard's smoke test in Chromium;
- the pack test, which installs the packed packages with npm and uses them.

## License

Shakedown is under the [Apache License 2.0](LICENSE). By contributing, you agree that your contribution is under the same license.
