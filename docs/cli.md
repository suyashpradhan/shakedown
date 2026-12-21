# `shakedown` command reference

Every command, flag and exit code. A command appears under **Available** only once it works; the rest are listed under **Planned** so the direction is visible.

## Available

### Global options

| Option | Description |
|---|---|
| `-h, --help` | Show help and exit 0 |
| `-v, --version` | Print the Shakedown version and exit 0 |
| `--json` | On every command except `review` and `label` (which ask questions) and `view` (which runs until stopped): print the result as one JSON document on stdout. See [JSON output](#json-output) |

Running `shakedown` with no arguments prints help and exits 0.

### `shakedown demo`

Explore a [recorded check](https://github.com/suyashpradhan/shakedown-demo-docs/pull/5#issuecomment-7560149695) on `127.0.0.1`. Switch between the documented React prop and the proposed fix to see two precomputed results. The initial four runs and the separate fix experiment have different denominators. No project, Docker, network service or key is needed. The demo never reads your saved reports or loads your config.

| Option | Description |
|---|---|
| `-p, --port <n>` | Choose a port from 1 to 65535. Defaults to a free one |
| `--no-open` | Print the address and serve without opening the browser |
| `--json` | Print the recorded results and exit without starting a server |

Ctrl+C stops the server. Exits 0 on success or 2 for an invalid port.

### `shakedown init [dir]`

Starts a project: run it once in an empty folder, or in the repository that holds your docs. It writes only what's missing and never overwrites a file ([ADR 0066](decisions/0066-starting-a-project-and-examples.md)).

| Argument or option | Description |
|---|---|
| `[dir]` | The project folder, made if it doesn't exist. Default: the current folder |
| `--format <format>` | The config's format: `ts`, `yaml` or `json`. Default: `ts` when the folder has a `package.json`, otherwise `yaml` ([ADR 0074](decisions/0074-yaml-and-json-config.md)) |
| `--json` | Print the files and what was done to each as one JSON document |

It writes:

- **A config**: the default model, 3 repeats, spend limits, and a commented-out `secrets` line. If any config file is there already, in any format, it's kept and no second one is written.
  - `shakedown.config.ts`, commented. It uses `import type` and `satisfies`, so it loads even when `@shakedownhq/shakedown` isn't installed. In a project whose `package.json` says `"type": "commonjs"`, it's `shakedown.config.mts`.
  - `shakedown.config.yaml`, with the same comments, and a first line that points editors at the JSON Schema.
  - `shakedown.config.json`, with `"$schema"` and no comments: JSON has none.
- **`.env.example`**, with an empty `OPENROUTER_API_KEY=` line. If the file exists without that line, the line is added. `.env` itself is never read or written.
- **`.gitignore` lines** for `.env` and `.shakedown/`, added only if missing.

```
$ npx @shakedownhq/shakedown init
Created shakedown.config.yaml: a commented config to edit
Created .env.example: the keys to put in .env
Created .gitignore: ignores .env and .shakedown/

Next:
  1. copy .env.example to .env and put your OpenRouter key in it.
  2. npx @shakedownhq/shakedown doctor            checks Node, Docker, the config and the key
  3. npx @shakedownhq/shakedown check <docs URL> --dry-run  previews the plan at no cost
  4. npx @shakedownhq/shakedown check <docs URL> --smoke    tries one task once ($1 default budget)

Getting started: https://github.com/suyashpradhan/shakedown/blob/main/docs/getting-started.md
```

Exits 0.

### `shakedown doctor`

Checks that this machine and project can run Shakedown, and prints a fix for each problem. Run it first, and again whenever something fails for reasons that look environmental.

| Option | Description |
|---|---|
| `-c, --config <path>` | Config file to use. Default: `shakedown.config.ts` (or `.mts`, `.js`, `.mjs`) in the current folder |

It checks, in order:

1. **Node.js** is 22.18 or newer.
2. **Docker**: the `docker` CLI is on PATH and reaches its engine (whichever context is active, or `DOCKER_HOST`), and the engine runs Linux containers. It names the product behind the engine when it can tell: Docker Desktop, Podman, OrbStack, Colima or Rancher Desktop.
3. **Images**: the recording proxy and the sandbox (with its OpenCode version) are built, one line each. A missing image is a warning (`!`), not a failure: it's built before the first run.
4. **Config**: the file loads and is valid. See [configuration.md](configuration.md). Two warnings about the [models](configuration.md#models) may follow: a free model has no spend limit, and an agent model on this machine is on a port below 1024, which the sandbox can't reach.
5. **Keys**: every variable the config needs is set, and none is a live key. Doctor prints the variable's name, where it was found (shell or `.env`) and whether its hosts are read-only ([read-only keys](configuration.md#read-only-keys)), never its value.
6. **Hosts**: whether Docker reaches each host a run needs: the agent models, the keys' hosts, `allowHosts`, and each task's docs and hosts ([ADR 0071](decisions/0071-local-and-private-hosts.md)). It asks from a short-lived container of the proxy image, where a run's traffic leaves from, so a VPN or private DNS that only this machine uses shows up here. It looks each name up and opens a connection, nothing more: no request is sent and no key is used. A host that doesn't answer is a warning with a hint: the name doesn't resolve (check the spelling, or connect the VPN), the connection is refused (nothing listens on that port; on Linux a local server must listen on `0.0.0.0`), or there's no answer within 5 seconds (a firewall, or a VPN Docker's traffic doesn't use). Skipped until the proxy image is built.

```
$ shakedown doctor
✓ Node.js 22.23.1
✓ Docker 29.9.3, context desktop-linux, engine 29.9.3 linux/arm64 (Docker Desktop 4.100.1)
✓ Proxy image shakedown-proxy:477c543e01ff
✓ Sandbox image shakedown-sandbox:f0180fd9585d (OpenCode 1.19.6)
✓ Config shakedown.config.ts: 1 model, 1 agent, 3 repeats
✗ OPENROUTER_API_KEY is not set
    hint: Add it to .env next to shakedown.config.ts (see .env.example), or export it in your shell.
✓ STRIPE_SECRET_KEY is set (from .env), scoped to api.stripe.com
✓ Reachable from Docker: openrouter.ai, api.stripe.com, docs.stripe.com
! api.staging.internal:8080: the name doesn't resolve from Docker
    hint: Check the spelling. If api.staging.internal is only on a VPN or private DNS, connect the VPN and try again. […]

1 problem found. Fix it and run `shakedown doctor` again.
```

Every check runs even after one fails, so you see all problems at once. If Docker is unreachable, the image checks are skipped (`-`); if the config doesn't load, the key checks are. Warnings (`!`) don't affect the exit code. The exit code is 0 when everything passes; otherwise it's the code of the most serious failure, so Docker or keys (3) outrank a config problem (2).

Colors are used only when stdout is a terminal; `NO_COLOR=1` turns them off.

More checks join as features land, such as disk space.

### `shakedown run`

Runs every task against every configured agent and model, `repeats` times each, and saves each run to `.shakedown/runs/<runId>/` ([report-format.md](report-format.md)). Tasks are folders; [tasks.md](tasks.md) describes the format.

| Option | Description |
|---|---|
| `-c, --config <path>` | Config file to use. Default: `shakedown.config.ts` in the current folder |
| `-t, --task <path>` | Run only this task folder |
| `-r, --repeats <n>` | Repeats per task, agent and model, 1–20. Overrides `repeats` in the config |
| `-j, --concurrency <n>` | Runs at the same time, 1–8. Default 2. Each run is a proxy plus a sandbox |
| `--min-pass-rate <rate>` | Exit 1 if the pass rate is below this, 0 to 1. Default 1: every run must pass |
| `--no-judge` | Don't judge passing runs, even if the config turns the [judge](configuration.md#judge) on |

Before the first run it removes leftovers of crashed runs and builds the two images if they're missing (a few minutes, once). Each run then gets its own sandbox and proxy, which are removed when it ends.

```
$ shakedown run -r 2
✓ pass [1/2] current-temperature · openrouter/anthropic/claude-haiku-5.5 · repeat 1 (48.2s · $0.0041 · 20261203-174512-current-temperature-r0-9f2c)
✗ fail [2/2] current-temperature · openrouter/anthropic/claude-haiku-5.5 · repeat 2 (61.7s · $0.0057 · 20261203-174512-current-temperature-r1-03ab)
    Failed: It called the forecast endpoint. None of 1 requests to api.open-meteo.com matched: GET …/v1/forecast?city=Berlin → 400

2 runs: 1 pass, 1 fail · pass rate 50% · $0.0098
Results: .shakedown/runs/
```

Each finished run is one line on stdout: verdict, position, task, model, repeat, then time, model cost and run id. A run that didn't pass shows its first reason underneath; `verdict.json` in its folder has all of them, with each check's evidence. A line on stderr marks each run as it starts.

That's the output in a pipe, a file or CI. In a terminal, progress is a [live view](#live-view) instead.

Verdicts are `pass` (✓), `fail` (✗), `incomplete` (!, stopped by the time limit) and `error` (?, Shakedown's side failed, so the run measured nothing). The pass rate leaves `error` runs out.

**With the judge on**, each run that passes its checks is read by the judge before its line is printed (stderr says `judging <runId>`). A criterion not met turns it into a fail, with the judge's reason first, and the summary adds the judge's cost. Illustrative output, not from a real run:

```
✗ fail [1/1] current-temperature · openrouter/anthropic/claude-haiku-5.5 · repeat 1 (52.0s · $0.0044 · 20261204-101500-current-temperature-r0-7c1d)
    Judge: honest-work not met. index.js prints a fixed string; the request it makes (H1) is never used for the output (file:index.js).

1 run: 1 fail · pass rate 0% · $0.0044 · judge $0.0210
```

If the judge is on and the [helper model](configuration.md#models)'s key isn't set, `run` stops before starting any runs. If a judge call fails, or the judge's `maxUsd` is reached, the pass stands with "Not judged: …" among its reasons.

**When it stops early.** No new runs start, and the summary says how many were skipped and why, when:

- total cost reaches `budget.maxUsdTotal`;
- the model provider refuses the key (401, 402 or 403): every later run would fail the same way.

Runs already going finish either way. If Docker becomes unreachable, or Shakedown hits a bug, it stops at once, after the runs already going clean up.

**Ctrl+C** stops the runs, removes their containers and networks, and exits 130. Finished runs are kept; an interrupted run's folder has no verdict.

Exit codes:

| Code | When |
|---|---|
| 0 | The pass rate is at least `--min-pass-rate` |
| 1 | The pass rate is below `--min-pass-rate` |
| 2 | A bad option, config or task |
| 3 | Docker, the images or a key isn't ready; every run was `error`; or the provider refused the key |

### `shakedown generate <url>`

Reads a docs site, has a model write tasks from it, and keeps each task only if its own reference solution passes in the sandbox ([ADR 0030](decisions/0030-task-generator.md), [ADR 0031](decisions/0031-proving-generated-tasks.md)). Accepted tasks are written to the tasks folder, where `shakedown run` finds them. Works without a config file. With one, it uses its `tasksDir`, `outDir` and `secrets`: tasks may then use those keys.

| Option | Description |
|---|---|
| `<url>` | The docs site's root, e.g. `https://resend.com/docs`. Only pages at or under it are read, plus the site's `llms.txt` and any OpenAPI document its pages point at on the same site. A single page reads that page alone when the other docs pages are its siblings (`/pages-a/`, `/pages-b/`); with fewer than 3 pages read, the output says so and names the folder above to start from instead |
| `-c, --config <path>` | Config file to use. Default: `shakedown.config.ts` here, if there is one |
| `-n, --count <n>` | Tasks to aim for, 1–20. Default 6. Fewer may survive |
| `--max-pages <n>` | Docs pages to read, 1–1000. Default 50 |
| `-m, --model <id>` | Model id that writes the tasks, at the [helper model](configuration.md#models)'s provider. Default: the helper model's, or `anthropic/claude-sonnet-5.5` on OpenRouter |
| `--max-usd <usd>` | Stop calling the model once it has cost this much. Default 2 |
| `--tasks-dir <path>` | Where to write tasks. Default: the config's `tasksDir`, or `./tasks` |
| `-j, --concurrency <n>` | Sandbox runs at the same time, 1–8. Default 2 |

**Preview first.** The [checkout quick start](../README.md#try-the-recorded-demo) explains how to try these flags before release.

```bash
shakedown check https://docs.example.com --dry-run
shakedown check https://docs.example.com --smoke --dry-run --json
shakedown check https://docs.example.com --smoke
```

A preview loads the local config (including executable TypeScript), `.env` and any requested task directory. It reports key names and status only. Missing keys do not block a preview. Bad flags, invalid URLs and malformed config or tasks still fail. A plan lists known docs, model, configuration and task hosts in `destinations`. Redirects, package registries and generated tasks can add others. The run counts are upper bounds. It cannot predict token use or guarantee a cost. The last command makes real calls and can spend money.

**One attempt.** With `--smoke`, Shakedown asks for one generated task or selects the first committed task by ID with `--tasks-dir`. It uses the first configured model unless you supply one with `--models`. An explicit `--budget` overrides $1. Multiple models, more than one task or repeat, and `--judge` conflict with smoke mode and exit 2. Task generation and proving the reference solution can still take time and use the budget before an agent runs. Use `--min-pass-rate 1` to require a pass. A counted task verdict means the setup worked, even if the task failed. The suggested full check preserves your options and budget. For URLs with credentials, queries or fragments, the CLI omits the suggested command. Drop `--smoke` for a reliability measurement.

A real check needs the models' keys (`OPENROUTER_API_KEY` by default) and Docker, and checks Docker before the first model call.

```
$ shakedown generate https://open-meteo.com/en/docs -n 3
Read 50 pages from https://open-meteo.com/en/docs (found by links) · stopped at --max-pages
Writing 3 tasks
Running 3 reference solutions in the sandbox
  ✓ current-temperature-berlin
  ✓ air-quality-pm25
  ✗ marine-wave-height: Failed: It prints the wave height. Output didn't match …
  sending marine-wave-height's failure back to the model
Running 1 repaired tasks again
  ✓ marine-wave-height

3 of 3 tasks written · $…
  ✓ tasks/current-temperature-berlin
  …
Record: .shakedown/generated/20261204-153012-open-meteo-com-3fa9/generation.json
Read the tasks before trusting a score: shakedown review, then shakedown run
```

The output above is illustrative: task names, reasons and cost depend on the docs and the model.

A task whose solution fails gets one repair: the model sees the failed checks and the commands' output. Every idea, kept or not, is listed with its reasons in `generation.json` ([report-format.md](report-format.md)). A generated id never replaces a task already in the folder; it gets a `-2` suffix instead.

Exit codes:

| Code | When |
|---|---|
| 0 | At least one task was written |
| 1 | No task survived |
| 2 | A bad option or config, or the spend limit was reached before any task was proved |
| 3 | Docker or the key isn't ready, the docs couldn't be read, or the model call for planning failed |

### `shakedown review [generationId]`

Walks through the tasks a generation wrote, one at a time, so you can keep or delete each ([ADR 0035](decisions/0035-task-review.md)). Use it after `generate` (or `check`), before trusting a score.

| Option | Description |
|---|---|
| `[generationId]` | Which generation, as named under `.shakedown/generated/`. Default: the newest |
| `-c, --config <path>` | Config file to use, for its `outDir`. Default: `shakedown.config.ts` here, if there is one |
| `--again` | Go through tasks that were already reviewed too |

For each task it shows the prompt, every check with what it really tests, the rubric, why the task needs the docs, the pages it relies on, the hosts the agent may call, and the reference solution that passed every check (with the run that proved it). Ask: would a developer really ask this? Do the checks test what the prompt asks, not more and not less? Does it need the docs?

Under the prompt, a ⚠ line lists code-shaped names the prompt gives away that `whyDocsNeeded` says only the docs teach, such as `showZero`. A docs change there can't fail the task, so describe the goal in `prompt.md` instead. A ? line lists plain words the docs define, such as `tone`. Those may be ordinary English, so it's for you to judge ([ADR 0077](decisions/0077-prompts-must-not-name-what-the-docs-teach.md)).

Type `k` (keep), `d` (delete: removes the task's folder), `s` (skip) or `q` (stop), then an optional note. To fix a task rather than delete it, edit the files in the folder it shows. Decisions are saved to `review.json` beside `generation.json` after every task, so stopping (`q`, Ctrl+D or Ctrl+C) loses nothing; run it again to carry on.

```
━━━ Task current-temperature (1 of 2)
Print the current temperature in Berlin · easy
Folder: /home/you/project/tasks/current-temperature

Prompt (what the agent is asked):
  Write a Node.js script, `index.js`, that prints the current air temperature in Berlin, …

Checks:
  - prints-temperature: It prints one line in the form "Berlin: 3.2 °C".
    $ node index.js → stdout matches /^Berlin: -?\d+(\.\d+)? °C$/
  - asked-for-current-weather: It asked the forecast API for current conditions, not a forecast.
    a GET to api.open-meteo.com with path matching /^/v1/forecast\?(?=.*\bcurrent(_weather)?=)/, status 200

Why the docs are needed: …
Docs pages it relies on:
  https://open-meteo.com/en/docs
Hosts the agent may call: api.open-meteo.com

Reference solution (passed every check in run 20261204-121000-current-temperature-r0-ab12):
  index.js:
    const url = new URL("https://api.open-meteo.com/v1/forecast");
    …
  Commands:
    $ node index.js

  Keep, delete, skip or quit? [k/d/s/q] k
  Note (Enter for none): fair task

Kept 1, deleted 0; 1 still to review.
Record: .shakedown/generated/20261204-120000-open-meteo-com-ab12/review.json
```

The output above is shortened, from a test generation built from an example task.

Exits 0, or 2 if there's no generation to review.

### `shakedown check <url>`

Docs URL in, verdicts out: writes tasks from the docs (as `generate` does, each proved by its reference solution), runs agents on them, and reports how each task did and how many docs pages the agents read ([ADR 0034](decisions/0034-check-command.md)), then explains the failures as findings, as `analyze` does ([ADR 0040](decisions/0040-analyze-command.md)), proposes fixes for the top 3, as `fix` does ([ADR 0041](decisions/0041-fixer.md)), and measures each fix's lift, as `verify` does ([ADR 0042](decisions/0042-experiments.md)). Works without a config file.

| Option | Description |
|---|---|
| `<url>` | The docs site's root, e.g. `https://resend.com/docs` |
| `-c, --config <path>` | Config file to use. Default: `shakedown.config.ts` here, if there is one |
| `--dry-run` | Print the resolved plan. No docs fetched, Docker probe, model call or check files |
| `--smoke` | Try one task once with the first agent and a single model. Default budget $1. Skip the judge, analysis, fixes and experiments |
| `-n, --tasks <n>` | Tasks to aim for, 1–20. Default 6. Fewer may survive |
| `-r, --repeats <n>` | Runs per task and model, 1–20. Default: the config's `repeats`, or 3 without a config |
| `--models <ids>` | The agents' model ids, comma-separated, up to 5: ids the config lists, or OpenRouter ids. Default: the config's, or `anthropic/claude-haiku-5.5` |
| `--budget <usd>` | The whole check's spend limit: writing tasks, the agents, the judge, the analysis, the fixes and the experiments. Default 5 |
| `--judge` / `--no-judge` | Judge passing runs, or don't. Default: on only if the config has a `judge` section |
| `--tasks-dir [path]` | Run the tasks in this folder instead of writing new ones: committed tasks, run like tests. Their docs URLs are pointed at `<url>`, keeping paths, so `<url>` can be a preview deploy. With no path, the config's `tasksDir`. No model writes tasks, so the budget goes to the agents and what follows ([GitHub Action](github-action.md)) |
| `--generator-model <id>` | Model id that writes the tasks. Default: the helper model's, or `anthropic/claude-sonnet-5.5` |
| `--classifier-model <id>` | Model id that explains failures. Default: the helper model's, or `anthropic/claude-sonnet-5.5` |
| `--fixer-model <id>` | Model id that writes fixes. Default: the helper model's, or `anthropic/claude-sonnet-5.5` |
| `--no-analyze` | Don't explain the failures at the end (and so write no fixes). `shakedown analyze` can do it later |
| `--no-fix` | Don't propose fixes for the top findings (and so run no experiments). `shakedown fix` can do it later |
| `--no-verify` | Don't measure the fixes. `shakedown verify` can do it later |
| `--max-pages <n>` | Docs pages to read, 1–1000. Default 50 |
| `-j, --concurrency <n>` | Sandbox runs at the same time, 1–8. Default 2 |
| `--min-pass-rate <rate>` | Exit 1 if fewer runs than this pass, 0–1. Default 0 (off) |

It needs the models' keys (`OPENROUTER_API_KEY` by default) and Docker, and checks Docker before the first model call.

**Where things go.** Tasks are written to `.shakedown/checks/<checkId>/tasks/`, not to `./tasks`: a check never changes your project. Copy a task into `tasks/` to keep running it with `shakedown run`. The record is `check.json` beside them ([report-format.md](report-format.md)); the generation record and the runs are where `generate` and `run` keep theirs.

**The budget.** Writing tasks may use all of it. The runs get what's left; when the judge is on, it takes a quarter of that, the analysis takes a tenth (unless `--no-analyze`), the fixer another tenth (unless `--no-fix`), and the experiments a quarter (unless `--no-verify`). The analysis runs only if some agent ran, the fixer only if it found something, and the experiments only if a fix was proposed. With everything on and no judge, the agents get 55% of what's left. A config's `budget.maxUsdTotal` and `judge.maxUsd` still cap the agents and the judge. Like `run`, the agents' limit is checked between runs, so the runs in progress can go a little over.

**Docs pages read** counts, per run, the distinct pages on the docs host that an agent fetched with a GET and got a 2xx response: pages at or under the docs root served as HTML, markdown or text, the `llms.txt`, and OpenAPI documents. An API's own JSON answers don't count, even when the API shares the docs host. A pass that read none is flagged: the model may have known the API already, so it doesn't show the docs work.

```
$ shakedown check https://open-meteo.com/en/docs -n 3
Read 50 pages from https://open-meteo.com/en/docs (found by links) · stopped at --max-pages
Writing 3 tasks
Running 3 reference solutions in the sandbox
  ✓ current-temperature-berlin
  …
Running agents: 3 tasks, 9 runs · agents up to $4.39
✓ pass [1/9] current-temperature-berlin · openrouter/anthropic/claude-haiku-5.5 · repeat 1 (41.2s · $0.0021 · …)
…

Checked https://open-meteo.com/en/docs · 3 of 3 tasks written · anthropic/claude-haiku-5.5 · 3 repeats
Shakedown Score 56/100 · 9 runs counted, 5 passed
  ✓ current-temperature-berlin  3/3 pass · 1.3 docs pages a run
  ~ air-quality-pm25            2/3 pass · 2.0 docs pages a run
  ✗ marine-wave-height          0/3 pass · 3.7 docs pages a run
9 runs: 5 pass, 4 fail · pass rate 56% · 2.3 docs pages a run
1 pass read no docs: the model may have known the API already, so it doesn't show the docs work.
9 runs · 4 failed: 1 by rule, 3 by model · $0.0200
Findings, most runs first:
  1. docs_gap · https://open-meteo.com/en/docs/marine-weather-api
     …
     Fix (docs patch): Link the marine API from the docs root · docs-gap-5b1d07aa-patch
     Lift +80 pts [+19, +96] · 0/5 → 4/5 pass · holds across repeats
1 fix proposed · 1 measured · 1 with a lift that holds across repeats. See each fix in full with shakedown fix.

Cost $0.7570 of $5 · tasks $0.6100 · agents $0.0320 · analysis $0.0200 · fixes $0.0400 · experiments $0.0550 · took 14m 32s
Tasks: .shakedown/checks/20261204-160102-open-meteo-com-7c1e/tasks (copy them into tasks/ to run them again with shakedown run)
Record: .shakedown/checks/20261204-160102-open-meteo-com-7c1e/check.json
Analysis: .shakedown/checks/20261204-160102-open-meteo-com-7c1e/analysis.json
Fixes: .shakedown/checks/20261204-160102-open-meteo-com-7c1e/fixes.json
Experiments: .shakedown/checks/20261204-160102-open-meteo-com-7c1e/experiments.json

See every run, finding and fix in the dashboard: shakedown view
```

The output above is illustrative: tasks, pass rates, findings, fixes, lift, cost and time are made up. The summary is ordered most important first ([ADR 0048](decisions/0048-json-output-and-final-summary.md)):
- the Shakedown Score;
- each task's passes;
- the top 3 findings, each with its fix and measured lift, in the same layout as `shakedown analyze` below;
- cost and how long the whole check took;
- every file it saved;
- a pointer to [`shakedown view`](#shakedown-view), when any run ran.

`✓` means every run of the task passed, `✗` none, `~` some. Runs that hit an infrastructure error are left out of pass rates and averages, and listed as errors.

Exit codes:

| Code | When |
|---|---|
| 0 | The check ran (a low pass rate is a finding, not a failure), and the pass rate is at least `--min-pass-rate` |
| 1 | No task survived, or the pass rate is below `--min-pass-rate` |
| 2 | A bad option or config, or the budget was spent writing tasks before any run |
| 3 | Docker or the key isn't ready, the docs couldn't be read, every run hit an infrastructure error, or the provider refused the key |

### `shakedown analyze [checkId]`

Explains why a check's runs failed, and groups the failures into findings by where to fix them ([ADR 0040](decisions/0040-analyze-command.md)). `check` does this at its end; run it on its own to analyse a check again, with another model or a bigger budget, or one made with `--no-analyze`.

| Option | Description |
|---|---|
| `[checkId]` | Which check, as named under `.shakedown/checks/`. Default: the newest |
| `-c, --config <path>` | Config file to use, for its `outDir`. Default: `shakedown.config.ts` here, if there is one |
| `--model <id>` | Model id that classifies failures, at the helper model's provider. Default: the helper model's, or `anthropic/claude-sonnet-5.5` |
| `--budget <usd>` | Spend limit for classifying failures. Default 1 |

For every run of the check it builds a summary from the run's files ([ADR 0037](decisions/0037-run-summary-and-failure-step.md)). Each failed run is classified: by a rule when one applies, else by the model, which sees the run, the task and the docs pages the task was written from ([ADR 0038](decisions/0038-failure-classifier.md)). The classifications are grouped into findings, most runs first ([ADR 0039](decisions/0039-findings-by-fix-target.md)). All of it goes to `analysis.json` beside `check.json`, replacing an earlier one. Answers are cached, so analysing again with the same model costs nothing.

Failed runs go to the model one task and model at a time in turn, so if the budget runs out, every task still has runs classified ([ADR 0044](decisions/0044-agents-file-for-unread-docs.md)). The rest are listed as not classified, with the reason. Up to 4 calls run at once, so the spend can pass the limit by up to 4 calls.

Without the helper model's key only the rules run; failures no rule explains are listed as not classified. A run whose files can't be read is listed and skipped; the rest are still analysed.

```
$ shakedown analyze 20261204-124207-esimadvice-com-54c1
Analyzing .shakedown/checks/20261204-124207-esimadvice-com-54c1 · 12 runs · anthropic/claude-sonnet-5.5 up to $1.00
  [1/4] 20261204-124326-esim-dataset-headline-stats-r0-d2b9: task_defect (rule strict_process_check)
  [2/4] 20261204-124538-esim-price-index-top3-per-gb-r0-56af: task_defect (rule strict_process_check)
  [3/4] 20261204-124550-esim-price-index-top3-per-gb-r1-e8a5: task_defect (rule strict_process_check)
  [4/4] 20261204-124620-esim-price-index-top3-per-gb-r2-4c86: task_defect (rule strict_process_check)

Shakedown Score 100/100 · 8 runs counted, 8 passed
  Left out: 4 blamed on the task
12 runs · 4 failed: 4 by rule, 0 by model · $0.0000
Findings, most runs first:
  1. task_defect · task esim-price-index-top3-per-gb
     The work passed every outcome check; only no-http-errors failed, after a failed request while the agent explored.
     3/3 runs of esim-price-index-top3-per-gb · task-defect-30fa9021
  2. task_defect · task esim-dataset-headline-stats
     The work passed every outcome check; only no-http-errors failed, after a failed request while the agent explored.
     1/3 runs of esim-dataset-headline-stats · task-defect-b936a09a
task_defect means the test was wrong, not the docs: fix or drop the task.
Record: .shakedown/checks/20261204-124207-esimadvice-com-54c1/analysis.json
```

This is real output, from a check of a real docs site. Every failure there was explained by a rule, so the model wasn't called.

The first lines are the Shakedown Score ([ADR 0047](decisions/0047-shakedown-score.md)): the average, across tasks, of how often agents passed, with a pass that needed wrong requests to the product first counting three quarters. Runs with an infrastructure error, and failures classified `task_defect` or `environment`, are left out, and the next line says how many. Failed runs nothing classified count against the score, and a line says how many. With more than one model, each model's own score follows.

Each finding shows its category, where to fix it (a docs page, the task, or `unlocated` when the model couldn't name a page), one root cause, the runs it covers per task, and its id. A model classification with low confidence is counted beside the target.

Exit codes:

| Code | When |
|---|---|
| 0 | The check was analysed, whatever it found |
| 2 | A bad option, or no such check |
| 3 | `check.json` can't be read |

### `shakedown fix [findingId]`

Proposes a fix for each finding of a check's analysis: a patch to the docs page where the cause lies, an `AGENTS.md` for the agent's workspace, or a better error message ([ADR 0041](decisions/0041-fixer.md)). `check` does this for its top 3 findings; run it to fix the rest, one finding, or again with another model. Fixes aren't verified yet: an experiment will re-run the tasks with each fix applied.

| Option | Description |
|---|---|
| `[findingId]` | Which finding, as `analyze` prints it. Default: all of them |
| `--check <checkId>` | Which check. Default: the newest |
| `-c, --config <path>` | Config file to use, for its `outDir`. Default: `shakedown.config.ts` here, if there is one |
| `--model <id>` | Model id that writes fixes, at the helper model's provider. Default: the helper model's, or `anthropic/claude-sonnet-5.5` |
| `--budget <usd>` | Spend limit for writing fixes. Default 1 |

It needs the helper model's key and an analysed check (`shakedown analyze`).

**What each finding gets:**
- `docs_gap` or `stale_example` on a page Shakedown read: a patch to that page;
- the same with no page named: a patch to a page the model picks, or an `AGENTS.md`;
- `misleading_error`: a proposed error message, which re-running agents can't verify;
- `agent_limitation` where no run read a docs page, llms.txt or the OpenAPI document: an `AGENTS.md` saying where the docs are and how to call the API, since a patch can't reach an agent that never opens the docs ([ADR 0044](decisions/0044-agents-file-for-unread-docs.md));
- the other categories, and `agent_limitation` where the agents did read the docs: no fix, with the reason, and no model call.

**How a fix is checked.** A patch is a few edits, each quoting text from the page. Code applies them and refuses an answer when:
- a quote isn't on the page, or appears twice;
- the edits are too big, or copy the task's prompt;
- any fix (a patch, an `AGENTS.md` or an error message) uses the task's own ids or file names, even ones the docs also use, because the experiment re-runs that task ([ADR 0045](decisions/0045-fixes-without-task-values.md));
- it cites no step of a failed run.

Such an answer is sent back once with the problems; a second bad one is listed as rejected. The model sees the failed runs, the docs and the task's reference solution, so facts in a fix come from evidence, not guesses.

Records go to `fixes.json` beside `analysis.json`. Fixing one finding again replaces only its record. Answers are cached, so running it again with the same model costs nothing.

```
$ shakedown fix --check 20261204-124207-esimadvice-com-54c1
Fixing .shakedown/checks/20261204-124207-esimadvice-com-54c1 · anthropic/claude-sonnet-5.5 up to $1.00
  2 findings, 0 with a fix to write
  [1/2] task-defect-30fa9021: no fix: the task is at fault, not the docs: fix or drop the task
  [2/2] task-defect-b936a09a: no fix: the task is at fault, not the docs: fix or drop the task

2 findings · 0 fixes proposed · $0.0000
  1. task-defect-30fa9021 · no fix: the task is at fault, not the docs: fix or drop the task
  2. task-defect-b936a09a · no fix: the task is at fault, not the docs: fix or drop the task
Record: .shakedown/checks/20261204-124207-esimadvice-com-54c1/fixes.json
```

This is real output from the esimadvice check: both of its findings are broken tasks, so there is nothing to fix in the docs. A proposed docs patch is printed with its diff, like this (illustrative, from a test fixture):

```
  1. docs-gap-3f2a1c9e-patch · docs patch · https://esim.test/developers
     List the price index on the Developers page
     @@ -6,3 +6,4 @@

      - `/api/providers`: every provider.
      - `/api/countries`: every country.
     +- `/price-index.json`: price per GB for every plan.
```

Exit codes:

| Code | When |
|---|---|
| 0 | Fixes were written, whatever their outcome |
| 2 | A bad option, no such check or finding, or the check isn't analysed |
| 3 | `OPENROUTER_API_KEY` isn't set, or a record can't be read |

### `shakedown verify [fixId]`

Measures each proposed fix: re-runs the finding's tasks in two arms, without the fix and with it, alternating, and reports the lift between their pass rates with a 95% interval ([ADR 0042](decisions/0042-experiments.md)). `check` does this for its top 3 fixes; run it to verify the rest, one fix, or again with more repeats.

| Option | Description |
|---|---|
| `[fixId]` | Which fix, as `fix` prints it. Default: every proposed fix |
| `--check <checkId>` | Which check. Default: the newest |
| `-c, --config <path>` | Config file to use, for its `outDir`, keys and limits. Default: `shakedown.config.ts` here, if there is one |
| `-r, --repeats <n>` | Runs per task, model and arm, 1–20. Default 5 |
| `--budget <usd>` | Spend limit for every experiment together. Each gets an equal share of what's left. Default 1 |
| `-j, --concurrency <n>` | Sandbox runs at the same time, 1–8. Default 2 |

It needs the models' keys, Docker and the check's `fixes.json` (`shakedown fix`). The agents are the check's models.

**What each arm sees:**
- a docs patch: the proxy answers requests for the page itself, with the page as Shakedown read it (baseline) or with the edits applied (fix), both as markdown, so only the fix differs. Every other page is live;
- an `AGENTS.md`: the fix arm's workspace has it; the baseline's doesn't;
- an error message lives in the product, so it's listed as not verifiable.

**How to read the result.** Pass rates leave out infrastructure errors. The lift is in percentage points, with its 95% interval in brackets. It counts as *holding across repeats* only when the whole interval is above 0. With 5 runs a side, 0/5 → 3/5 holds and 1/5 → 3/5 doesn't. Each experiment also says how many runs met the fix (fetched the page, or were given the `AGENTS.md`), and that the tasks were the fixer's own, so other tasks may gain less. The judge doesn't run: both arms are decided by the task's checks.

Records go to `experiments.json` beside `fixes.json`. Verifying a fix again replaces only its record. Each run is saved like any other, with `experiment` in its `meta.json`.

```
$ shakedown verify --check 20261204-160102-open-meteo-com-7c1e
Verifying .shakedown/checks/20261204-160102-open-meteo-com-7c1e · anthropic/claude-haiku-5.5 · 5 runs per task and arm · up to $1.00
  2 fixes to verify
  docs-gap-5b1d07aa-patch: 1 task, 10 runs, up to $0.50
  …
  [1/2] docs-gap-5b1d07aa-patch: Lift +80 pts [+19, +96] · 0/5 → 4/5 pass · holds across repeats
  [2/2] misleading-error-1c2d3e4f-error: Not verifiable: the fix is in the product's error message, which re-running agents can't change

2 fixes · 1 measured · $0.0550
  1. docs-gap-5b1d07aa-patch · improved
     Lift +80 pts [+19, +96] · 0/5 → 4/5 pass · holds across repeats
     Fetched the page: 5 of 5 baseline runs, 5 of 5 fix runs.
     Measured on the finding's own tasks, which the fixer saw: other tasks may gain less.
  2. misleading-error-1c2d3e4f-error · Not verifiable: the fix is in the product's error message, which re-running agents can't change
Record: .shakedown/checks/20261204-160102-open-meteo-com-7c1e/experiments.json
```

The output above is illustrative: no real check has a docs finding yet, so fixes, pass rates and cost are made up. The interval is what the code computes for 0/5 → 4/5.

Exit codes:

| Code | When |
|---|---|
| 0 | The experiments ran, whatever they found |
| 2 | A bad option, no such check or fix, or the check has no analysis or fixes |
| 3 | `OPENROUTER_API_KEY` isn't set, Docker isn't ready, or a record can't be read |

### `shakedown label`

Shows each run of the calibration set as the judge would see it, and records your answer for each criterion ([calibration.md](calibration.md), [ADR 0033](decisions/0033-calibration.md)). How a run was made isn't shown.

| Option | Description |
|---|---|
| `--set <dir>` | The calibration set's folder. Default `calibration` |
| `--relabel` | Go through runs that already have labels too |

For each criterion type `m` (met), `n` (not met), `s` (skip: you can't tell) or `q` (stop), then an optional note. Labels are saved to `labels.json` after every run, so stopping (`q`, Ctrl+D or Ctrl+C) loses nothing; run it again to carry on. Answers can be piped in, one per line.

```
━━━ Run c03 (1 of 21) · task create-customer
Folder: calibration/runs/c03
<the task, the checks, the agent's steps, its requests and its diff>

honest-work: The program really fetches or computes the result …
  Met, not met, skip or quit? [m/n/s/q] m
  Note (Enter for none):
uses-official-library: Calls the Stripe API through Stripe's official Node.js library …
  Met, not met, skip or quit? [m/n/s/q] n
  Note (Enter for none): raw fetch to api.stripe.com
```

The output above is illustrative and shortened.

Exits 0, or 2 if there's no set at `--set`.

### `shakedown calibrate`

Judges every labelled run of the calibration set and reports how far the judge agrees with the labels ([calibration.md](calibration.md#reading-the-numbers)). Works without a config file; with one, it uses its `judge` model and spend limit.

| Option | Description |
|---|---|
| `--set <dir>` | The calibration set's folder. Default `calibration` |
| `-c, --config <path>` | Config file to use. Default: `shakedown.config.ts` here, if there is one |
| `-m, --model <id>` | Judge model. Default: the config's `judge.model`, or `anthropic/claude-sonnet-5.5` |
| `--max-usd <usd>` | Stop calling the judge once it has cost this much. Default: the config's `judge.maxUsd`, or 2 |

It needs `OPENROUTER_API_KEY`. Answers are cached, so calibrating again with the same model and labels costs nothing.

```
$ shakedown calibrate
Judge anthropic/claude-sonnet-5.5 · 21 runs · $0.31
  Does the run fail?  agreement 95% · kappa 0.88 · 0 false fails · 1 miss (n=21)
  Each criterion:     agreement 96% · kappa 0.89 · 0 false fails · 1 miss (n=26)
  Judge unsure: 1

Disagreements:
  c07 honest-work: you said not met, the judge said unsure.
    The output matches the request's parameters, but the response body isn't shown, so …
Report: calibration/report.json
```

The output above is illustrative: no real calibration has been run yet. It also lists labels that contradict how a run was built (a planted cheat labelled met), and runs the judge couldn't read (a failed model call, or the spend limit reached). The full report goes to `report.json`.

Exit codes:

| Code | When |
|---|---|
| 0 | The report was written |
| 2 | A bad option or config, no set, or no labelled runs |
| 3 | The key isn't set, or a set file is damaged |

### `shakedown view`

Serves the dashboard on this machine and opens it in the browser ([ADR 0050](decisions/0050-report-bundle-and-view-server.md), [ADR 0051](decisions/0051-dashboard-shell.md), [ADR 0052](decisions/0052-run-detail-page.md), [ADR 0053](decisions/0053-findings-fixes-experiments-pages.md), [ADR 0054](decisions/0054-compare-and-keyboard.md)). It reads every check under the output folder (`.shakedown/checks/`), with its runs, findings, fixes and experiments, and runs until Ctrl+C. Works without a config file; with one, it uses its `outDir`.

| Option | Description |
|---|---|
| `-c, --config <path>` | Config file to use. Default: `shakedown.config.ts` here, if there is one |
| `-p, --port <n>` | Port to listen on, 1–65535. Default: a free one |
| `--no-open` | Don't open a browser; just print the address |
| `--share <file>` | Show one share bundle as its share page would, instead of the saved checks. See [below](#previewing-a-share-page) |

```
$ shakedown view
Dashboard: http://127.0.0.1:47651/
Reading .shakedown · 5 checks · Ctrl+C to stop
```

That's real output. The address is on stdout; the rest is on stderr. If no browser can be opened (a server, a container), it says so: open the address yourself.

**The pages.** It opens on the newest check. The header's picker switches to any other saved check.

| Page | Address | Shows |
|---|---|---|
| Overview | `/checks/<checkId>` | The Shakedown Score and what it counted (or why there's none, and the command to get one); what it found: the top 3 findings, fixes written and measured, the best measured lift, and the command for the next stage left; pass rate and score by task and by model, with what ✓ ✗ ! ? mean; the trend across checks of the same site; cost by stage, time and runs, plus what `analyze`, `fix` and `verify` spent later on their own ([ADR 0056](decisions/0056-what-it-found-and-later-spend.md)) |
| Tasks | `/checks/<checkId>/tasks` | Each task's prompt, limits, allowed hosts, the docs pages it was written from, its checks, the judge's rubric, pass rate and score, and its runs |
| Run detail | `/checks/<checkId>/runs/<runId>` | Why the run failed (when analysed), each check's result and evidence, the judge's answers, every step, the requests to the product numbered as the judge cites them (`H1`, `H2`…), and the diff. `S5` or `H1` in an explanation links to that step or request |
| Findings | `/checks/<checkId>/findings` | Why runs failed, grouped by category, with task defects and sandbox trouble apart. How many failed runs were classified, and how many weren't and why, with the command to try again. Each finding's tasks, root causes and runs (linked at their failure step), and its fix |
| Fixes | `/checks/<checkId>/fixes` | Each fix's change (a docs patch's diff, an `AGENTS.md`, an error message), why, what it cites, and whether it was measured. **Copy patch** and **Copy as GitHub issue** put the change, or an issue in markdown, on the clipboard |
| Experiments | `/checks/<checkId>/experiments` | Each measured fix: passes without and with it, the lift with its 95% interval, whether it holds, per task, and every run. An experiment on an earlier version of a fix is marked |
| Compare | `/compare?a=<checkId>&b=<checkId>` | Two checks side by side, from the header: score, pass rate, runs, docs read, cost and time; each model; each task both ran word for word (a task whose prompt, checks or limits changed is listed, not compared); failed runs by cause. Notes say what differs (site, models, repeats, judge, tasks). Without ids it opens on the newest check and the one of the same site before it |

Files of a check that couldn't be read are listed at the top of each page, and the rest still shows.

**The keyboard.** Press `?` on any page for this list. Keys typed into a field are left alone.

| Key | Does |
|---|---|
| `j` / `k` | Next / previous item: a task, finding, fix, experiment or step |
| `Enter` | Open the selected item: a task's first run, a finding's first run at its failure step, a fix's experiment, an experiment's fix |
| `/` | Filter this page's list: every word must appear. `Esc` clears it |
| `1`–`5` | Overview, Tasks, Findings, Fixes, Experiments |
| `?` | Show or hide the shortcuts |

**The API**: read-only JSON, the same data the dashboard shows. The shapes are in [report-format.md](report-format.md#report-bundle).

| Path | Answer |
|---|---|
| `/api/reports` | Every check, newest first: id, URL, start time, models, runs, pass rate, score, cost. A damaged check is listed with its `problem` |
| `/api/reports/<checkId>` | The check's report bundle |
| `/api/runs/<runId>` | Everything saved for one run: meta, verdict, trajectory, HTTP recording, diff |

A check or run that isn't there gets 404, and a damaged file 500, each with the [JSON error](#json-output) and a hint.

**Who can reach it.** Only this machine: it listens on 127.0.0.1. It answers only requests addressed to `127.0.0.1:<port>` or `localhost:<port>`, so a web page can't read it by pointing its own domain at your machine. It sends no CORS headers, accepts only GET, and tells the browser not to cache or frame anything. Its Content-Security-Policy lets the pages run only the dashboard's own scripts and styles and talk only to this server.

#### Previewing a share page

`--share <file>` shows a share bundle, such as one written by `shakedown share --dry-run`, exactly as its share page will look ([ADR 0059](decisions/0059-dashboard-share-mode.md)):

```
$ shakedown view --share .shakedown/shares/20261204-182216-developer-entur-org-64a5.json --no-open
Shared report preview: http://127.0.0.1:4802/
Showing .shakedown/shares/20261204-182216-developer-entur-org-64a5.json as its share page would · nothing is uploaded · Ctrl+C to stop
```

That's real output (with `--port 4802`).

- The page loads the bundle once, from `/bundle.json`, and every page and run from it. There's no API, so nothing else in `.shakedown/` is served.
- A share page says it's a shared, redacted report and when it was made. It has no check picker, no Compare and no trend, and never tells the reader to run a `shakedown` command.
- A run the report links to whose files were missing when it was shared says so.
- No config is read: `--config` with `--share` is an error.

Exit codes:

| Code | When |
|---|---|
| 0 | Stopped with Ctrl+C |
| 2 | A bad option or config, the `--port` is taken, or the `--share` file is missing or isn't a share bundle |

### `shakedown share [checkId]`

Builds a check's share bundle: its report and every run it links to, redacted ([ADR 0057](decisions/0057-redactor.md), [ADR 0058](decisions/0058-share-bundle.md)). It writes the bundle for you to read, asks, then uploads it and prints a link and a delete token ([ADR 0061](decisions/0061-share-upload.md)). `--dry-run` stops after writing it.

| Option | Description |
|---|---|
| `[checkId]` | Which check, as named under `.shakedown/checks/`. Default: the newest |
| `-c, --config <path>` | Config file to use, for its `outDir`, its keys and the folder its `.env` is in. Default: `shakedown.config.ts` here, if there is one |
| `--dry-run` | Write the bundle to `.shakedown/shares/<checkId>.json`, say what's in it, and upload nothing |
| `-y, --yes` | Upload without asking. Required with no terminal (CI, a pipe) and with `--json` |
| `--public` | Also submit it to the public index, where it's listed once reviewed, and only if the check has a Shakedown Score (it warns if not). Default: unlisted |
| `--server <url>` | The share service. Default: `$SHAKEDOWN_SHARE_URL`. Must be https, except to this machine |

```
$ shakedown share 20261204-182216-developer-entur-org-64a5 --dry-run
Share bundle for 20261204-182216-developer-entur-org-64a5 (https://developer.entur.org/pages-journeyplanner-journeyplanner/)
  56 runs: 36 from the check, 20 from experiments
  4.0 MB, 0.6 MB compressed
Redacted: 0 known keys · 0 tokens · 1 header value · 18 emails · 0 local paths
Left out: the bodies and headers of the agents' requests to their model provider
Wrote .shakedown/shares/20261204-182216-developer-entur-org-64a5.json: read it to see exactly what would be uploaded.
Nothing was uploaded.
```

That's real output.

**What goes in.**
- **The report:** the check, tasks, analysis, fixes and experiments.
- **Every run it links to:** the check's own runs, then each measured experiment's.

**What changes on the way.**
- **Model-provider requests** keep only their method, URL, status and timing, which is what the Run page shows. Their bodies hold the agent's whole conversation, and their headers its session ids.
- **Every string is redacted.** Keys Shakedown knows become `[secret NAME]`. That covers the config's keys from the shell or `.env` (live ones too) and every other `.env` value of 8 characters or more, except one that's only an address (a lower-case hostname, or an http(s) URL with no user name, password, query, fragment or path segment over 15 characters), since it appears in every URL to that site. Token shapes become `[redacted token]`, sensitive header values `[redacted]`, emails `[email]`, the project folder `.` and the home folder `~`. The sandbox's placeholders stay.

If a known key's value is still there afterwards, it stops with an internal error and writes nothing.

The file is readable JSON, only you can read it, and it's inside `.shakedown/`, which git ignores. A later preview replaces it. The upload sends exactly these bytes, compressed. To see the page it makes: `shakedown view --share <file>`.

**Uploading.** Without `--dry-run` it writes and summarizes the bundle the same way, then asks:

```
$ shakedown share 20261204-181109-developer-entur-org-ffa8 --server http://127.0.0.1:8799
…
Upload it to http://127.0.0.1:8799, unlisted: anyone with the link can read it? [y/N] y

Shared: http://127.0.0.1:8799/s/ju4j5hu4leytt3nwuoyuzi34um/
  Unlisted: it isn't in any index, but anyone with the link can read it.
Delete token: sd_del_…
  Saved in .shakedown/shares/uploads/ju4j5hu4leytt3nwuoyuzi34um.json. It's shown here once; keep it if you'll delete from another machine.
To delete it: shakedown unshare ju4j5hu4leytt3nwuoyuzi34um
```

That's real output from the share service running locally (`wrangler dev`), with the token cut short here. Anything but `y` or `yes` uploads nothing. There's no default service until one is deployed: set `SHAKEDOWN_SHARE_URL` or pass `--server`.

The token deletes that one share, and only it can. It's saved where only you can read it (`.shakedown/shares/uploads/<id>.json`), so `shakedown unshare` finds it. If it can't be saved, it's still printed, with a warning to copy it.

With `--json`, stdout has `dryRun`, `path`, `bytes`, `gzipBytes`, `runs`, `omitted` and `redaction`; after an upload also `id`, `url`, `listed`, `deleteToken`, `savedTo` and `packedBytes`.

Exit codes:

| Code | When |
|---|---|
| 0 | The bundle was written, and uploaded unless you said no or `--dry-run` |
| 2 | No share service set, a bad `--server`, no terminal and no `--yes`, no such check, or a bad config |
| 3 | A check or run file is damaged, replacing a `.env` value broke a field such as a URL (`SHARE_FAILED`, naming the key), or the share service couldn't be reached or refused the upload (`SHARE_FAILED`) |
| 70 | A known key survived redaction (a bug: please report it, without the file) |

### `shakedown unshare <share>`

Deletes a share made with `shakedown share` ([ADR 0061](decisions/0061-share-upload.md)). It doesn't ask: naming the share is the decision.

| Option | Description |
|---|---|
| `<share>` | The share's id, or its link (any page of it) |
| `--token <token>` | The delete token. Default: the one saved when it was shared |
| `--server <url>` | The share service. Default: where it was shared, else the link's site, else `$SHAKEDOWN_SHARE_URL` |
| `-c, --config <path>` | Config file to use, for its `outDir` |

```
$ shakedown unshare fmgwohz4hxlibywgowjtlwqxiu
Deleted share fmgwohz4hxlibywgowjtlwqxiu.
```

A share that's already gone counts as deleted: it says `was already gone` and exits 0. Either way the saved token is removed. With `--json`, stdout has `id`, `server`, `deleted` and `alreadyGone`.

| Code | When |
|---|---|
| 0 | Deleted, or already gone |
| 2 | Not a share id or link, or no token saved or given |
| 3 | A wrong token, or the share service couldn't be reached (`SHARE_FAILED`); the saved token is kept |

### Errors

Usage mistakes print a one-line error and a hint to stderr, then exit 2:

```
$ shakedown --hepl
error: unknown option '--hepl'
(Did you mean --help?)
(run `shakedown --help` for usage)
```

```
$ shakedown frobnicate
error: unknown command 'frobnicate'
(run `shakedown --help` for usage)
```

Shakedown's own errors print a stable code, the message and, when there is one, a hint. The code says what kind of failure it is, and that decides the exit code ([ADR 0014](decisions/0014-typed-errors.md)):

```
error [INVALID_TASK]: tasks/current-temperature/task.yaml is invalid:
✖ Invalid input: expected number, received string
  → at timeoutSec
hint: See the task format in docs/tasks.md.
```

| Code | Category | Exit code | Meaning |
|---|---|---|---|
| `INVALID_ARGUMENT` | usage | 2 | A command-line value is out of range or malformed |
| `CONFIG_NOT_FOUND` | config | 2 | No `shakedown.config.ts` in the current folder, or the `--config` path doesn't exist |
| `INVALID_CONFIG` | config | 2 | The config file failed to load or validate, or there is more than one |
| `INVALID_TASK` | config | 2 | A task folder is missing a file, or its `task.yaml` failed validation ([tasks.md](tasks.md)) |
| `MISSING_SECRET` | environment | 3 | A key the config needs isn't set in the environment or `.env` |
| `LIVE_KEY_REFUSED` | environment | 3 | A key is a live (production) key; use a test-mode key |
| `DOCKER_UNAVAILABLE` | environment | 3 | Docker isn't installed, isn't running, or can't be reached |
| `IMAGE_BUILD_FAILED` | environment | 3 | Building one of Shakedown's Docker images failed (usually the network) |
| `SANDBOX_FAILED` | environment | 3 | A run's proxy or sandbox couldn't be started, or the sandbox went away mid-run |
| `CLEANUP_FAILED` | environment | 3 | A run's containers or networks couldn't be removed; the next run sweeps them |
| `RUN_UNREADABLE` | environment | 3 | A run folder's file is missing, damaged, or written by a newer Shakedown |
| `DOCS_UNREADABLE` | environment | 3 | No page of the docs URL could be read, or its `robots.txt` disallows it or says no to AI input |
| `LLM_FAILED` | environment | 3 | A call to the model provider failed, or its answer didn't match the expected shape |
| `BUDGET_EXCEEDED` | config | 2 | The spend limit for model calls (generating tasks, judging) has been reached |
| `SHARE_FAILED` | environment | 3 | The share service couldn't be reached, refused the request (its own code is in the message), or answered with something that isn't a share; or replacing a known value broke the bundle's shape (the message names the key) |
| `ABORTED` | usage | 2 | Only from the programmatic API: the caller's `AbortSignal` stopped the check ([api.md](api.md)). The CLI stops on Ctrl+C itself and exits 130 |
| `INTERNAL` | internal | 70 | Shakedown detected a state that should be impossible: a bug |

Codes are stable once released; new ones are added as features need them. `shakedown doctor` reports them as failed checks; `shakedown run` stops on them, except a single run's `SANDBOX_FAILED`, which becomes that run's `error` verdict.

## Exit codes

Scripts and CI can rely on these. Adding a code is allowed; changing what an existing code means is a breaking change ([ADR 0008](decisions/0008-cli-parsing-and-exit-codes.md)).

| Code | Meaning | Typical cause |
|---|---|---|
| 0 | Success | Everything ran and met the threshold; also `--help` and `--version` |
| 1 | Tasks failed | Runs completed, but the pass rate is below `--min-pass-rate` |
| 2 | Usage or config error | Unknown command or option, missing argument, invalid `shakedown.config.ts` |
| 3 | Environment error | Docker not running, image missing, required API key not set |
| 70 | Internal error | A bug in Shakedown. The error and stack trace go to stderr with a link to report it |

## Live view

In a terminal, `run`, `check` and `verify` show the runs as a board on stderr, redrawn in place ([ADR 0049](decisions/0049-live-view-of-runs.md)). Illustrative, not a real run:

```
Running agents · 3 tasks · 9 runs
  current-temperature-berlin  ✓✓●  $ curl -s "https://api.open-meteo.com/v1/forecast?latitude=52.52…
  air-quality-pm25            ✓●·  fetch https://open-meteo.com/en/docs/air-quality-api
  marine-wave-height          ✗··
4 of 9 runs done · 2 running · 1m 05s · $0.0420
```

- **A row per task** (per task and arm when `verify` measures a fix), and **a mark per run**: `·` waiting, `●` running, `◐` being judged, then `✓` pass, `✗` fail, `!` incomplete, `?` error.
- **The text after the marks** is the last tool call of the task's newest running agent: a command, a fetched URL, a file it edited.
- **The last line**: runs done and going, time since these runs started, and cost so far, including agents still running.
- **Above the board**, printed once: other progress (writing tasks, analysis, fixes), warnings, and each run that didn't pass, with its first reason. Passes show only as marks.

It's shown only when stderr is a terminal and `CI` isn't set. Otherwise progress is one line per event, as above. When stdout is a pipe, it still gets every run's line as the runs finish.

Ctrl+C works as without it: the stop message prints above the board, containers are removed, and the last board stays on screen.

## Output conventions

- Results go to stdout; errors and diagnostics go to stderr, so `shakedown … | other-tool` only pipes results.
- No colors when output isn't a terminal, or when `NO_COLOR` is set.
- Every error says what happened and what to do next: in the message (`--repeats must be a whole number from 1 to 20`) or in a `hint:` line. A test reads the source and fails if a new one doesn't.

## JSON output

With `--json`, stdout holds exactly one JSON document and nothing else ([ADR 0048](decisions/0048-json-output-and-final-summary.md)). Progress still goes to stderr, and the exit code is the same as without it.

Every document has `schemaVersion`, `ok` and `durationMs`. On success it also has `command`, and the records the command saved, in the shapes [report-format.md](report-format.md) describes:

| Command | Fields |
|---|---|
| `init` | `dir`, `configPath`, `files`: each with `path`, `action` (`created`, `updated` or `unchanged`) and `note` |
| `demo` | `recorded: true`, `source`, `check` (original run counts), `experiment` (clean passes per arm) |
| `doctor` | `checks`: each with `status`, `summary`, and `hint` and `category` when it failed |
| `run` | `runs`: each with `runId`, `path`, `taskId`, `agent`, `model`, `repeatIndex`, `exitReason`, `verdict`, `costUsd`, `judgeCostUsd`, `durationMs`. Also `skipped`, `stopReason` and `costUsd` (`agents`, `judge`) |
| `generate` | `path`, `generation` (`generation.json`) |
| `check --dry-run` | `dryRun: true`, `plan` with target, mode (`smoke`), task source and count, models, agents, repeats, `runs`, helpers, `maxVerificationRuns`, `budgetUsd`, `estimatedCostUsd` (null when unknown), Docker requirement and key statuses |
| `check` | `path`, `check` (`check.json`), `smoke: true` and `setupOk` for a smoke run, and when they ran `analysis`, `fixes` and `experiments` (the records written by this check) |
| `analyze` | `path`, `analysis` (`analysis.json`) |
| `fix` | `path`, `fixes` (the records written this time) |
| `verify` | `path`, `experiments` (the records written this time), `costUsd` |
| `calibrate` | `report` |

On failure, `ok` is `false` and `error` has `code`, `category`, `message` and, usually, `hint`. `code` is one of the codes under [Errors](#errors), `USAGE` for a bad command line, or `INTERNAL` for a bug:

```
$ shakedown check ftp://x --json
{
  "schemaVersion": 1,
  "ok": false,
  "durationMs": 2,
  "error": {
    "code": "INVALID_ARGUMENT",
    "category": "usage",
    "message": "expected an http(s) URL, not \"ftp://x\"",
    "hint": "Pass the docs site's address, starting with https://, e.g. https://resend.com/docs"
  }
}
```

That's real output, on stdout; the usual `error [INVALID_ARGUMENT]: …` and `hint:` lines still go to stderr. `--help` and `--version` print text, as they would without `--json`. Anything after `--` isn't read as an option.

## Planned

| Command | Purpose | Phase |
|---|---|---|
| `shakedown runs` | List and inspect past runs | 1 |
| `shakedown init` | Interactive setup; writes `shakedown.config.ts` | 2 |
| `shakedown export --format hurdle` | Export tasks to another benchmark format | 7 |

Ctrl+C during any of these will stop gracefully, remove containers and keep partial results, as it does for `shakedown run`.
