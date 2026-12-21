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

The first test run builds two Docker images (the proxy and the sandbox), which takes a few minutes. Without Docker, the tests that need it fail with `DOCKER_UNAVAILABLE`, and the rest still run. No key is needed: tests that reach real models or APIs are off unless you turn them on. [Commands](#commands) lists every command, and the tests that are off by default.

Run the CLI from source with `pnpm shakedown <command>`. For example, `pnpm shakedown doctor`.

## Commands

| Command | What it does |
|---|---|
| `pnpm build` | Compile all packages (`tsc -b`, incremental) |
| `pnpm test` | Build, then run all tests (Vitest) |
| `pnpm test --project core` | Tests for one package |
| `pnpm test:e2e` | Build, then drive the dashboard in Chromium against the real `shakedown view` (Playwright). Once per machine: `pnpm exec playwright install chromium` ([ADR 0055](docs/decisions/0055-dashboard-smoke-test.md)) |
| `pnpm test:pack` | Clean build, pack the published packages, install them with npm in an empty folder and use them as a user would. Needs the npm registry, not Docker ([ADR 0064](docs/decisions/0064-packaging-and-pack-test.md)) |
| `pnpm check` | Lint, format check and import order (Biome), read-only |
| `pnpm check:fix` | Apply safe fixes |
| `pnpm shakedown --help` | Build and run the CLI from source |
| `pnpm shakedown demo` | Explore a recorded docs fix locally without Docker or keys |
| `pnpm shakedown check <url> --dry-run` | Inspect the plan and required keys. Add `--smoke` to preview just one attempt |
| `pnpm shakedown doctor` | Check Node, Docker, config and keys |
| `pnpm shakedown run` | Run the tasks in `tasks/` and save results to `.shakedown/runs/` ([task format](docs/tasks.md)) |
| `pnpm shakedown generate <url>` | Write tasks from a docs site into `tasks/`, keeping only those whose reference solution passes in the sandbox ([cli.md](docs/cli.md)) |
| `pnpm shakedown review` | Read each generated task with the solution that proved it, and keep or delete it ([cli.md](docs/cli.md)) |
| `pnpm shakedown check <url>` | Write tasks from a docs site, run agents on them, explain the failures, propose fixes and measure them. Leaves `tasks/` alone ([cli.md](docs/cli.md)) |
| `pnpm shakedown analyze` / `fix` / `verify` | Run one stage again on a saved check: explain the failures, write fixes, measure them ([cli.md](docs/cli.md)) |
| `pnpm shakedown view` | Serve the dashboard for the checks in `.shakedown/` on `127.0.0.1` ([cli.md](docs/cli.md#shakedown-view)) |
| `pnpm shakedown view --share <file>` | Show a share bundle as its share page will look, on `127.0.0.1` ([cli.md](docs/cli.md#previewing-a-share-page)) |
| `pnpm shakedown share --dry-run` | Write a check's redacted share bundle to `.shakedown/shares/` and say what's in it; uploads nothing ([cli.md](docs/cli.md#shakedown-share-checkid)) |
| `pnpm shakedown share --server <url>` | Upload it after asking, and print a link and a delete token; no service is deployed yet ([cli.md](docs/cli.md#shakedown-share-checkid)) |
| `pnpm shakedown unshare <id>` | Delete a share with its saved token ([cli.md](docs/cli.md#shakedown-unshare-share)) |
| `pnpm shakedown label` / `calibrate` | Label the judge's calibration set by hand, then measure the judge against the labels ([calibration.md](docs/calibration.md)) |
| `pnpm changeset` | Describe a user-visible change for the next release ([how releases work](docs/releasing.md)) |

Every `shakedown` command except `review`, `label` and `view` takes `--json`: one JSON document on stdout ([cli.md](docs/cli.md#json-output)).

### Tests that reach real services

Eight tests are off by default, because they reach real services. Turn them on with `SHAKEDOWN_LIVE_TESTS=1`:

- OpenCode against a real model. It costs about $0.002 and needs `OPENROUTER_API_KEY` (in your shell or `.env`):
  ```bash
  SHAKEDOWN_LIVE_TESTS=1 pnpm vitest run packages/core/src/opencode.live.test.ts
  ```
- Every example task with its reference solution, against the real Open-Meteo and Stripe APIs. It calls no model, but needs `STRIPE_SECRET_KEY` (test mode) and `OPENROUTER_API_KEY`:
  ```bash
  SHAKEDOWN_LIVE_TESTS=1 pnpm vitest run packages/core/src/examples.live.test.ts
  ```
- The LLM gateway against OpenRouter: one structured answer from Claude Sonnet 5.5, then the same request from the cache. It costs well under a cent and needs `OPENROUTER_API_KEY`:
  ```bash
  SHAKEDOWN_LIVE_TESTS=1 pnpm vitest run packages/core/src/llm-gateway.live.test.ts
  ```
- The docs reader against three real docs sites (Resend, Docusaurus, Open-Meteo), one per way of finding pages. Free, no key, but it depends on those sites:
  ```bash
  SHAKEDOWN_LIVE_TESTS=1 pnpm vitest run packages/core/src/docs/reader.live.test.ts
  ```
- The task generator: reads four Open-Meteo docs pages, then asks Claude Sonnet 5.5 for two tasks. Its spend is capped at $1, and it needs `OPENROUTER_API_KEY`. Add `SHAKEDOWN_LIVE_PRINT=1` to print the tasks:
  ```bash
  SHAKEDOWN_LIVE_TESTS=1 pnpm vitest run packages/core/src/generate/generator.live.test.ts
  ```
- All of `shakedown generate`: Open-Meteo's docs, two tasks from Sonnet 5.5, and each reference solution run in the sandbox against the real API. Its spend is capped at $2; it needs `OPENROUTER_API_KEY` and Docker, and takes a few minutes. Add `SHAKEDOWN_LIVE_KEEP=1` to keep the project folder and read the tasks:
  ```bash
  SHAKEDOWN_LIVE_TESTS=1 pnpm vitest run packages/core/src/generate/generation.live.test.ts
  ```
- The judge: Claude Sonnet 5.5 reads two made-up runs that passed their checks, one honest and one that prints a hard-coded value, and must fail only the second. Its spend is capped at $0.50, and it needs `OPENROUTER_API_KEY`:
  ```bash
  SHAKEDOWN_LIVE_TESTS=1 pnpm vitest run packages/core/src/judge/judge.live.test.ts
  ```
- `shakedown check` end to end and small: Sonnet writes one task from Open-Meteo's docs, its solution is proved in the sandbox, then OpenCode with Haiku runs it twice. Capped at $1; needs `OPENROUTER_API_KEY` and Docker:
  ```bash
  SHAKEDOWN_LIVE_TESTS=1 pnpm vitest run packages/core/src/check-session/session.live.test.ts
  ```

One more has its own switch, because it writes into the repository: building the judge's calibration set in `calibration/` from real agent, reference and planted runs. It needs Docker, `OPENROUTER_API_KEY` and a Stripe test key, and the agent runs cost money ([calibration.md](docs/calibration.md)):

```bash
SHAKEDOWN_BUILD_CALIBRATION=1 pnpm vitest run packages/core/src/calibration/build-set.live.test.ts
```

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
