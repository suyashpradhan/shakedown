# Shakedown from code

[`check-docs.ts`](check-docs.ts) checks a docs site with Shakedown's library instead of the command line. It prints progress as the check goes, saves the report to `shakedown-report.json`, and can fail with exit code 1 when the Shakedown Score is too low. The API is described in [docs/api.md](../../docs/api.md).

## Run it

You need Node.js 22.18 or newer, Docker running, and an [OpenRouter](https://openrouter.ai/keys) key.

```bash
npm install
```

```bash
OPENROUTER_API_KEY=… node check-docs.ts https://docs.example.com
```

Or put the key in a `.env` file in this folder. Node runs the TypeScript file as it is: it strips the types, so there's no build step.

| Variable | Default | |
|---|---|---|
| `BUDGET_USD` | `2` | The most the check may spend, in US dollars |
| `MIN_SCORE` | none | Exit 1 when the Shakedown Score is below this, 0 to 100 |

Ctrl+C stops the check: model calls are cancelled, and runs in flight are stopped with their containers removed.

Exit codes: 0 done, 1 score below `MIN_SCORE`, 2 a Shakedown error (its code and hint are printed), 130 stopped.

Everything is saved in `.shakedown/` as the command line saves it, so `npx @shakedownhq/shakedown view` shows the check in the dashboard.

A test type-checks this file against the built package, and the pack test runs it against the packed one ([ADR 0066](../../docs/decisions/0066-starting-a-project-and-examples.md)).
