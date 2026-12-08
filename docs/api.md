# Programmatic API

`@shakedownhq/shakedown` runs a check from your own code. It does what `shakedown check <url>` does, and reports progress as typed events. You can stop it with an `AbortSignal`. ([ADR 0063](decisions/0063-programmatic-api.md))

```bash
npm install @shakedownhq/shakedown
```

It needs what the CLI needs:
- Node 22.18 or later;
- Docker running;
- an OpenRouter key in `OPENROUTER_API_KEY`, set in the environment or in `.env` next to your config.

## Example

<!-- api-docs.test.ts type-checks this block against the built package. Keep it the first `ts` block. -->

```ts
import { createShakedown, ShakedownError } from "@shakedownhq/shakedown";

const shakedown = createShakedown({ configPath: "./shakedown.config.ts" });

// Ctrl+C stops the check: runs in flight stop and their containers are removed.
const controller = new AbortController();
process.once("SIGINT", () => controller.abort());

try {
  const report = await shakedown.check({
    target: { docsUrl: "https://docs.example.com" },
    tasks: { generate: 6 },
    models: ["anthropic/claude-haiku-5.5"],
    repeats: 3,
    budgetUsd: 5,
    verifyFixes: true,
    signal: controller.signal,
    onEvent: (event) => {
      if (event.type === "phase") console.log(`→ ${event.phase}`);
      if (event.type === "run-finished") console.log(`  ${event.taskId}: ${event.status}`);
    },
  });
  console.log(`Shakedown Score: ${report.shakedownScore ?? "n/a"}`);
  for (const finding of report.findings) console.log(`- ${finding.title}`);
} catch (error) {
  if (error instanceof ShakedownError && error.code === "ABORTED") console.log("Stopped.");
  else throw error;
}
```

## `createShakedown(options?)`

Nothing is read until you call a method.

| Option | Default | |
|---|---|---|
| `configPath` | `shakedown.config.ts` (or `.mts`, `.js`, `.mjs`) in `cwd`, if there is one | The config file ([configuration.md](configuration.md)) |
| `cwd` | `process.cwd()` | Where to look for the config and `.env` |
| `env` | `process.env` | Where keys are read from, before `.env` |

## `check(options)`

| Option | Default | |
|---|---|---|
| `target.docsUrl` | required | The docs site's root, `http(s)://…` |
| `tasks.generate` | 6 | Tasks to write from the docs, 1 to 20 |
| `models` | the config's models, or `anthropic/claude-haiku-5.5` | 1 to 5 OpenRouter model ids for the agents |
| `repeats` | the config's `repeats`, or 3 without a config | Runs per task and model, 1 to 20 |
| `budgetUsd` | 5 | The whole check's spend limit, in US dollars |
| `judge` | on if the config has a `judge` section | A judge reads passing runs |
| `analyze` | `true` | Classify failures and group them into findings |
| `fix` | `true` | Write fixes for the top 3 findings (needs `analyze`) |
| `verifyFixes` | `true` | Measure each fix's lift by re-running its tasks (needs `fix`) |
| `maxPages` | 50 | Docs pages read at most, 1 to 1000 |
| `concurrency` | 2 | Sandbox runs at the same time, 1 to 8 |
| `onEvent` | none | Called as the check goes. A listener that throws stops the check |
| `signal` | none | Stops the check (see [Stopping a check](#stopping-a-check)) |

The budget is split as the CLI splits it ([cli.md](cli.md)). Writing tasks comes first; the agents, judge, classifier, fixer and experiments then share what's left.

Everything is saved where the CLI saves it: `<outDir>/checks/<checkId>/`, with the runs under `<outDir>/runs/`. So `shakedown view` shows a check run from code, too.

### The report

`check()` resolves to:

| Field | |
|---|---|
| `checkId`, `dir` | The check's id and folder |
| `shakedownScore` | 0 to 100, or `null` when nothing was analysed or no run counted |
| `score` | How the score is made up, per task and per model ([report-format.md](report-format.md)) |
| `passRate` | Passed runs over runs without an infrastructure error, or `null` |
| `costUsd` | Everything the check cost |
| `findings`, `fixes`, `experiments` | The saved records, as in `analysis.json`, `fixes.json` and `experiments.json` |
| `check` | The saved `check.json` |

### Events

Each event has a `type`:

| `type` | Fields | When |
|---|---|---|
| `phase` | `phase`, `budgetUsd?` | A step starts: `reading-docs`, `writing-tasks`, `running-agents`, `analyzing`, `fixing`, `verifying`. A step that's off, or has nothing to do, is skipped |
| `docs-read` | `pages`, `truncated` | The docs were read |
| `task-proved` | `taskId`, `passed` | A written task's reference solution ran in the sandbox. A failed task can be repaired and proved again |
| `run-started` | `runId`, `taskId`, `model`, `purpose`, `experiment?` | An agent run started. `purpose` is `check`, or `experiment` with `experiment: { fixId, arm }` |
| `run-finished` | the same, plus `status`, `costUsd` | It finished: `pass`, `fail`, `incomplete` or `error` |
| `run-classified` | `classification` | A failed run was classified |
| `fix-written` | `record` | A fix was written for a finding, or skipped with a reason |
| `experiment-measured` | `record` | A fix's lift was measured |
| `warning` | `message` | Worth knowing, doesn't stop the check, e.g. the budget ran out before every run |

New event types may be added in a minor version. So a `switch` over `event.type` should ignore types it doesn't know.

### Stopping a check

When `signal` fires:
- model calls in flight are cancelled;
- agent runs are stopped and their containers removed;
- no new run starts;
- `check()` rejects with a `ShakedownError` whose `code` is `ABORTED`.

Runs that finished before the stop stay saved. A check stopped before its runs ended saves no `check.json`. One stopped later keeps the `check.json` it had already written.

Shakedown installs no signal handlers of its own: stopping on Ctrl+C is up to you, as in the example.

### Errors

Errors are `ShakedownError`s with a stable `code`, a `category` and often a `hint`:

| Code | When |
|---|---|
| `INVALID_ARGUMENT` | An option is out of range; the message names it |
| `CONFIG_NOT_FOUND`, `INVALID_CONFIG` | The config file |
| `MISSING_SECRET`, `LIVE_KEY_REFUSED` | No OpenRouter key, or a live Stripe key where only test keys are allowed |
| `DOCKER_UNAVAILABLE`, `IMAGE_BUILD_FAILED` | Docker isn't running, or an image couldn't be built |
| `DOCS_UNREADABLE` | The docs couldn't be read, or robots.txt refuses |
| `LLM_FAILED`, `BUDGET_EXCEEDED` | Writing the tasks failed, or spent the budget before any task was proved |
| `ABORTED` | The signal fired |

## What the API covers

`createShakedown`, its options, events and report, and `ShakedownError` with its codes, follow semver from v0.1.0.

`@shakedownhq/shakedown` exports much more: the pieces the CLI is built from, and every schema. Those exports may change in any minor version until they're documented here.
