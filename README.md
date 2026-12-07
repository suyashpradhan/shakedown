# Shakedown

**Can a coding agent actually succeed with your product, and if not, what exactly should you fix?**

Shakedown sends real coding agents through your docs and APIs, finds out why they fail, proposes a fix, and proves the fix works by running the agents again and measuring the difference.

> **Status: early development.** Not on npm yet: you can run it from this repository (see [Try it](#try-it)). The first public release (v0.1.0) is planned for 20 December 2026.

## The problem

Developers increasingly build with coding agents such as Claude Code, Cursor, Codex and OpenCode. Agents read your docs, pick SDK methods, write code and run it. When the docs are vague, an example is stale, or an error message misleads, the agent doesn't file an issue. It fails quietly, or worse, reports success that didn't happen.

Tools that tell you *that* agents fail exist. Shakedown aims to tell you **why**, **what to change**, and **whether the change actually helped**.

## How it works

1. **Generate tasks** from your docs: realistic requests like "send an email with an attachment using the Node SDK", each with deterministic checks.
2. **Run real agents** on each task several times, in a throwaway Docker sandbox. Every network request goes through a recording proxy, so we see what the agent *did*, not what it *claimed*. The sandbox only ever holds placeholder keys; the proxy swaps in real ones for allowed hosts, over HTTPS only.
3. **Judge** each run: checks in code first, an LLM judge only for what code can't verify.
4. **Find root causes:** the step where things went wrong and why (docs gap, stale example, misleading error, SDK bug, missing capability, agent limitation, our own sandbox).
5. **Propose fixes** grounded in the exact page or step that caused the failure.
6. **Verify fixes:** re-run the agents with the patched page served through the proxy, so you can test a docs change before publishing it, and report the pass-rate lift across repeats.

Agents are non-deterministic, so Shakedown always reports rates over repeated runs, never a single pass or fail. Every number it reports is computed in code; models only make judgments.

### The name

A *shakedown run* is a new ship's first test voyage, taken to find every problem before it enters real service. Shakedown does that for your docs and APIs: it sends real agents through them before your users' agents do.

## Try it

You need Node.js 22.18 or newer, pnpm, Docker running, and an [OpenRouter](https://openrouter.ai/keys) key: the agents, the task writer and the classifier all call models through it.

```bash
git clone https://github.com/suyashpradhan/shakedown.git
cd shakedown
pnpm install
cp .env.example .env
```

Put your key in `.env` as `OPENROUTER_API_KEY`. `.env` is ignored by git, and the key never enters the sandbox: the agent sees a placeholder, and the recording proxy swaps in the real value only on requests to OpenRouter.

```bash
pnpm shakedown doctor
```

It checks Node and Docker, with a fix for each problem. Then test a docs site:

```bash
pnpm shakedown check https://open-meteo.com/en/docs --budget 2
```

It writes tasks from the docs, runs agents on each a few times in the sandbox, explains why runs failed, proposes fixes, and measures each fix by running the agents again. `--budget` is the most it may spend in dollars, across all of that. The first run builds two Docker images, which takes a few minutes. The terminal shows each run as it goes and ends with a summary.

```bash
pnpm shakedown view
```

It prints a local address (`http://127.0.0.1:<port>/`) and opens it in your browser: the score, what it found, each run step by step, the fixes as patches, and the measured lift. Everything is read from `.shakedown/` in the folder you ran `check` in; nothing is uploaded.

To share a check, first see exactly what would leave your machine:

```bash
pnpm shakedown share --dry-run
pnpm shakedown view --share .shakedown/shares/<checkId>.json
```

The first writes the check and its runs as one file, with known keys, tokens, emails and local paths replaced, and says what it replaced. The second shows that file as its share page would look. Uploading (`shakedown share`, which asks first and prints a link and a delete token) needs a share service; none is deployed yet ([cli.md](docs/cli.md#shakedown-share-checkid)).

To rerun a stage on its own, with another model or a bigger budget: `shakedown analyze`, `shakedown fix` and `shakedown verify`. Every command takes `--json` for scripts. All of it is in [docs/cli.md](docs/cli.md).

To run a check from your own code, with typed events and an `AbortSignal`: `createShakedown().check()` from `@shakedownhq/core` ([docs/api.md](docs/api.md)).

## Roadmap

| Phase | Outcome | State |
|---|---|---|
| 0. Scaffold | Monorepo, build, lint, tests, CI, `shakedown --help` | Done |
| 1. Run engine | One task × OpenCode × N repeats in a sandbox with a recording proxy; trajectories, checks, verdicts | Done |
| 2. Generate + judge | Docs URL in, tasks out; calibrated judge; `shakedown check <url>` | Done |
| 3. Findings, fixes, verify | Root causes, patches, measured lift, Shakedown Score | Done |
| 4. CLI + dashboard | Live terminal view, `--json`, local web dashboard | Done |
| 5. Share | Redacted, shareable report links | |
| 6. Release | v0.1.0 on npm | |

## Development

Requirements:

- Node.js 22.18 or newer
- pnpm. Any version works, because pnpm switches to the version pinned in `package.json`:
  ```bash
  npm install -g pnpm
  ```
- Docker, running. The tests use the real engine and build two images on first run: the proxy (~380 MB) and the sandbox (~780 MB, with OpenCode). Python is not needed on your machine: the proxy's Python code is tested inside its image

```bash
pnpm install
```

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

CI runs install, Biome, build, tests, the dashboard's smoke test in Chromium and the pack test on every pull request, with Node 22.18 and 24. Merges to main also run the [release workflow](docs/releasing.md).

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

## Examples

[`examples/`](examples/) has four:

- two task projects to run or copy, Open-Meteo (no key) and Stripe (test mode), with five tasks between them, each with a reference solution that proves the task is fair;
- a script that runs a check from code with `@shakedownhq/core`;
- a GitHub Actions workflow that checks a docs site every week.

[examples/README.md](examples/README.md) says how to run them.

## Repository layout

```
packages/
  schemas/    Data shapes for every concept; browser-safe          @shakedownhq/schemas
  runner/     Docker sandbox, recording proxy, agent adapters      @shakedownhq/runner
  core/       The programmatic API; everything else                @shakedownhq/core
  cli/        The `shakedown` command                              @shakedownhq/cli
  dashboard/  Local web UI, bundled into the CLI                   private
examples/     Task projects (Open-Meteo, Stripe), a library script, a GitHub Actions workflow
docs/
  README.md         Every page, by task
  getting-started.md  From install to the first check, with npm
  architecture.md   How it fits together
  cli.md            Commands, flags, exit codes
  configuration.md  shakedown.config.ts, keys and secrets
  tasks.md          Task folders: task.yaml, prompt.md, fixtures, checks
  report-format.md  On-disk and report formats
  api.md            The programmatic API
  releasing.md      How a release reaches npm
  decisions/        Architecture decision records (ADRs)
  learning-log.md   What each build step does and why
```

## Documentation

[docs/README.md](docs/README.md) lists every page by what you want to do.

- [Getting started](docs/getting-started.md), with the published package
- [Architecture](docs/architecture.md)
- [CLI reference](docs/cli.md)
- [Configuration](docs/configuration.md)
- [Task format](docs/tasks.md)
- [Programmatic API](docs/api.md)
- [Calibrating the judge](docs/calibration.md)
- [Report and artifact formats](docs/report-format.md)
- [Releasing](docs/releasing.md)
- [Contributing](CONTRIBUTING.md) and [security policy](SECURITY.md)
- [Decision records](docs/decisions/)
- [Learning log](docs/learning-log.md)

## License

[Apache-2.0](LICENSE)
