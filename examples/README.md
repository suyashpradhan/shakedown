# Examples

| Example | What it shows |
|---|---|
| [`open-meteo/`](open-meteo/) | A project with hand-written tasks for [Open-Meteo](https://open-meteo.com/en/docs), a free weather API with no key: `current-temperature` (easy), `hourly-forecast-csv` (medium), `historical-max-temperature` (hard) |
| [`stripe/`](stripe/) | The same for [Stripe](https://docs.stripe.com/) in test mode, with the product's key kept out of the sandbox: `create-customer` (easy), `checkout-session` (medium). Needs `STRIPE_SECRET_KEY`, a test-mode key (`sk_test_…`) |
| [`in-house-api/`](in-house-api/) | An internal API on your machine, with its own docs and key, checked with writes allowed and read-only: `list-design` (read), `add-member` (write). Needs only a made-up `TEAM_API_KEY` |
| [`library/`](library/) | Checking a docs site from code with `createShakedown().check()`: progress events, the report as JSON, a score threshold, Ctrl+C |
| [`github-actions/`](github-actions/) | A workflow that checks your docs every week and keeps the report |

To start your own project, run `npx @shakedownhq/shakedown@0.2.0-rc.2 init` in an empty folder ([getting started](../docs/getting-started.md)).

## The task projects

Each has a config, task folders, and a reference solution for every task. All use Claude Haiku 5.5 through OpenRouter, so you need `OPENROUTER_API_KEY` too. Each config runs every task 3 times; `-r 1` runs each once.

Outside this repository, copy a project's folder and run it with the published command:

```bash
npx @shakedownhq/shakedown@0.2.0-rc.2 run --config shakedown.config.ts -r 1
```

### Running them from the repository

From the repository root, with Docker running and the keys in the root `.env`:

```bash
(set -a; . ./.env; set +a; pnpm shakedown doctor --config examples/open-meteo/shakedown.config.ts)
```

```bash
(set -a; . ./.env; set +a; pnpm shakedown run --config examples/open-meteo/shakedown.config.ts -r 1)
```

The subshell loads the root `.env` into that one command only. Shakedown looks for `.env` next to the config file, so a `.env` inside `examples/stripe/` works too (it's ignored by git).

Results go to `.shakedown/runs/` inside each example folder. Stripe runs create real test-mode objects (customers, products, Checkout Sessions) in the account the key belongs to. A live key is refused.

**Cost.** Mostly the docs pages the agent reads: each page it fetches goes into the model's context. A task that reads no docs costs a fraction of a cent with Haiku. Each config caps the total at $3 (`budget.maxUsdTotal`), and `shakedown run` prints each run's cost.

### Layout

```
open-meteo/
├─ shakedown.config.ts
├─ tasks/
│  └─ current-temperature/
│     ├─ task.yaml        # checks included
│     └─ prompt.md
└─ solutions/
   └─ current-temperature/
      └─ index.js         # what a correct answer looks like
```

The task format is in [docs/tasks.md](../docs/tasks.md).

### Reference solutions

`solutions/` sits beside `tasks/`, never inside a task folder, because task folders are copied into the sandbox and the agent would see them. They exist to prove each task is fair: a correct answer passes and a wrong one fails. This test runs them through the real orchestrator, with no model involved:

```bash
SHAKEDOWN_LIVE_TESTS=1 pnpm vitest run packages/core/src/examples.live.test.ts
```

It costs nothing but calls the real Open-Meteo and Stripe APIs ([ADR 0026](../docs/decisions/0026-example-tasks-with-reference-solutions.md)). If you change a task, run it.

The Stripe tasks also have a rubric criterion for the judge, `uses-official-library`. The judge's calibration set is built from these projects ([calibration.md](../docs/calibration.md)); it keeps its own copy of each task, so changing one here doesn't change what its labels meant.
