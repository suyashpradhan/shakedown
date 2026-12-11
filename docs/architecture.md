# Architecture

The current picture of how Shakedown is built. Updated whenever a step changes it. The reasoning behind each choice lives in the [decision records](decisions/); this page links to them rather than repeating them.

**State as of 2026-12-07 (Phase 6):** everything below is built. The share service is written but not deployed.

## System overview

```
┌──────────────────────── packages/cli (shakedown) ────────────────────────┐
│ init · doctor · check · generate · run · analyze · fix · verify ·        │
│ view · share · export · runs                                             │
└───────────────┬──────────────────────────────────────────────┬──────────┘
                │ calls                                         │ view
┌───────────────▼──────────── packages/core ─────────────┐  ┌───▼──────────────────┐
│ Orchestrator · Config · Docs reader · Task generator ·  │  │ packages/dashboard   │
│ Checks engine · Judge · Analyzer · Fixer · Experiments ·│  │ React + Vite SPA,    │
│ Scoring · Storage · LLM gateway · Report bundler ·      │  │ served by a local    │
│ Redactor                                                │  │ Hono server          │
└───────────────┬─────────────────────────────────────────┘  └───┬──────────────────┘
                │ starts runs                                     │
┌───────────────▼──────────── packages/runner ──────────────┐     │
│ Per-run Docker network                                     │     │
│  sandbox (agent CLI + workspace) ──► proxy ──► internet    │     │
│  proxy = mitmproxy + Python addon: record · rewrite ·      │     │
│          key swap · guards                                 │     │
│ Agent adapters: OpenCode (v1); Claude Code, Codex (later)  │     │
└───────────────┬────────────────────────────────────────────┘     │
                │                                                   │
┌───────────────▼──────── packages/schemas ────────────────────────▼─┐
│ zod schemas + inferred types for every concept. No Node APIs, so    │
│ the dashboard and hosted share pages can use them in a browser.     │
└─────────────────────────────────────────────────────────────────────┘

Storage: .shakedown/ in the user's project (JSON/JSONL artifacts per run; SQLite index later)
```

## Packages

Dependencies point one way only, and the build and package manager enforce it ([ADR 0005](decisions/0005-package-layout-and-dependency-direction.md)):

```
schemas  ◄── runner ◄── core ◄── cli
   ▲
   └────────── dashboard
```

| Package | npm | Responsibility | Status |
|---|---|---|---|
| `@shakedownhq/shakedown` | public, **what users install** ([ADR 0073](decisions/0073-one-public-package.md)) | Re-exports `core`'s API and runs `cli`'s command. No logic | Exports match `core`'s; the command runs |
| `@shakedownhq/schemas` | internal | Data shapes for every concept; `SCHEMA_VERSION`; `ShakedownError` | Task, check, run, trajectory, HTTP schemas; typed errors |
| `@shakedownhq/runner` | internal | Docker sandbox, proxy, agent adapters, cleanup | Skeleton |
| `@shakedownhq/core` | internal, **the** API (re-exported by `shakedown`) | Everything else; re-exports `schemas` | Skeleton (`SHAKEDOWN_VERSION`) |
| `@shakedownhq/cli` | internal, `bin: shakedown` (kept so `npx @shakedownhq/cli` works) | Commands, prompts, output, exit codes. Thin: no domain logic | `--help`, `--version`, exit codes |
| `@shakedownhq/dashboard` | private, bundled into the CLI | Local web UI over the same data: React, Vite, TanStack Router and Query, Tailwind; built into `cli/dist/dashboard` | Overview, Tasks, Run detail, Findings, Fixes, Experiments, Compare; keyboard navigation ([ADR 0051](decisions/0051-dashboard-shell.md), [ADR 0052](decisions/0052-run-detail-page.md), [ADR 0053](decisions/0053-findings-fixes-experiments-pages.md), [ADR 0054](decisions/0054-compare-and-keyboard.md)); a Playwright smoke test against the real server ([ADR 0055](decisions/0055-dashboard-smoke-test.md)); what a check found and what was spent on it later, on the Overview ([ADR 0056](decisions/0056-what-it-found-and-later-spend.md)); its server and API are in the CLI ([ADR 0050](decisions/0050-report-bundle-and-view-server.md)) |

All five published packages share one version number. "Internal" packages are still on npm, because npm needs them to install `@shakedownhq/shakedown` ([ADR 0009](decisions/0009-versioning-with-changesets.md)).

## Components

| Component | Package | Responsibility | Phase |
|---|---|---|---|
| CLI | cli | Parse commands, render output, map errors to exit codes ([ADR 0008](decisions/0008-cli-parsing-and-exit-codes.md)) | 0 ✓, grows every phase |
| Schemas | schemas | zod schemas, inferred TS types, `schemaVersion` on every artifact ([ADR 0013](decisions/0013-data-schemas-with-zod.md)) | 1 ✓ |
| Typed errors | schemas | `ShakedownError`: stable code, category, hint; the CLI maps category to exit code ([ADR 0014](decisions/0014-typed-errors.md)) | 1 ✓ |
| Config | core | Load and validate `shakedown.config.ts` with Node's type stripping ([ADR 0015](decisions/0015-config-loading-with-node-type-stripping.md)); see [configuration.md](configuration.md) | 1 ✓ |
| Secrets | core | Read keys from the environment and `.env`, scope each to hosts, refuse live keys, keep values out of logs ([ADR 0016](decisions/0016-handling-secrets.md)) | 1 ✓ |
| Docker access | runner | Run the `docker` CLI without a shell, parse its JSON ([ADR 0017](decisions/0017-docker-through-the-cli.md)) | 1 ✓ |
| Live view | cli | The runs as a board on stderr in a terminal: a row per task, a mark per run, the last tool call, time and cost, drawn with Ink; one line per event elsewhere ([ADR 0049](decisions/0049-live-view-of-runs.md)) | 4 ✓ |
| Machine output | cli | `--json` on every non-interactive command: one document on stdout with the records the command saved, or `{ok: false, error}`, with the same exit code ([ADR 0048](decisions/0048-json-output-and-final-summary.md)) | 4 ✓ |
| Doctor | core + cli | Check Node, Docker, images, config and keys; one line per check with a fix | 1 ✓ |
| Sandbox image | runner | Node 22 + OpenCode 1.19.6, non-root, trusts only the run's proxy CA, proxy variables preset ([ADR 0019](decisions/0019-sandbox-image.md)); a Node preload sends agents that libraries create through the proxy too ([ADR 0025](decisions/0025-proxying-library-agents.md)) | 1 ✓ |
| Run environment | runner | Per-run networks, hardened proxy and sandbox, tar-on-stdin copies, `exec` with in-container timeouts, streamed stdout and an early stop ([ADR 0046](decisions/0046-step-and-spend-limits-per-run.md)), three-layer cleanup ([ADR 0020](decisions/0020-run-environment.md)) | 1 ✓ |
| Proxy | runner | Record all traffic; swap placeholder keys (HTTPS only, [ADR 0027](decisions/0027-keys-only-over-https.md)); allowlist; fail closed. mitmproxy + `shakedown_proxy.py` ([ADR 0018](decisions/0018-recording-proxy.md)). Serves listed pages itself for experiments, labelling the exchange ([ADR 0042](decisions/0042-experiments.md)) | 1 ✓, 3 ✓ (serve) |
| Agent adapters | runner | Run the agent headless and normalize its events to `TrajectoryStep`. OpenCode: prompt on stdin, only the model provider contacted, provider errors, and a clean exit in the middle of the agent's turn, are `infra_error`; model calls and cost are counted as they stream, and the run stops at the task's `maxSteps` (`max_steps`) or its spend limit (`aborted`) ([ADR 0021](decisions/0021-opencode-adapter.md), [ADR 0043](decisions/0043-runs-cut-short.md), [ADR 0046](decisions/0046-step-and-spend-limits-per-run.md)) | 1 ✓ (OpenCode) |
| Checks engine | core | Deterministic checks run inside the sandbox and against the agent's HTTP records; evidence per check; the run's verdict ([ADR 0022](decisions/0022-checks-engine.md)) | 1 ✓ |
| Storage | core | One folder of files per run: atomic writes, a secret guard on every write, versioned reads. A SQLite index comes when queries need it ([ADR 0023](decisions/0023-run-store.md)) | 1 ✓ (files) |
| Tasks | core | Load task folders: `task.yaml` (manifest and checks), `prompt.md`, `fixtures/`; hash each folder ([tasks.md](tasks.md)) | 1 ✓ |
| Orchestrator | core + cli | Expand task × agent × model × repeat; a worker pool (default 2, max 8); each run from empty sandbox to saved verdict; stop on spent budget or a refused key; `shakedown run` ([ADR 0024](decisions/0024-orchestrator.md)). A run the computer slept through is `infra_error` ([ADR 0043](decisions/0043-runs-cut-short.md)). Retries, streamed events and the step limit are deferred | 1 ✓ |
| Docs reader | core | Docs URL → page map: pages found by `llms.txt`, sitemap or links; markdown as served, the HTML page's main content converted, or an OpenAPI document written out as markdown; the `llms.txt` is a page too; same site and path only, except specs anywhere on the site; honours `robots.txt` and `Content-Signal` ([ADR 0029](decisions/0029-docs-reader.md), [0036](decisions/0036-llms-txt-and-openapi-pages.md)) | 2 ✓, 3 |
| Task generator | core | Page map → tasks: plan over a page index, write each task from its pages, validate in code (hosts named in the cited pages, configured keys only, a command check and an HTTP check), one repair try ([ADR 0030](decisions/0030-task-generator.md)). Each task's reference solution then runs in the sandbox through the real orchestrator; a failing one gets one repair from the evidence; only passing tasks are written to `tasksDir`. `shakedown generate <url>`, no config needed ([ADR 0031](decisions/0031-proving-generated-tasks.md)). `shakedown review` shows each written task with the reference solution that proved it, to keep or delete ([ADR 0035](decisions/0035-task-review.md)) | 2 ✓ |
| Judge | core | For runs that passed every check: a model answers `honest-work` and the task's rubric from labelled, capped evidence; code checks every citation; a `not_met` that cites the run fails it, nothing else changes the verdict. Off unless configured ([ADR 0032](decisions/0032-judge.md)) | 2 ✓ |
| Calibration | core + cli | A committed set of passing runs (agent, reference-solution and planted cheats) built through the real system; `shakedown label` shows each blind, as the judge sees it; `shakedown calibrate` judges the labelled runs and reports agreement, Cohen's kappa, false fails and misses, per run and per criterion ([ADR 0033](decisions/0033-calibration.md), [calibration.md](calibration.md)) | 2 ✓ (set not built yet) |
| Check | core + cli | `shakedown check <url>`: `runGeneration`, then `runAll` on the tasks that survived, then a summary computed in code (pass rate and docs pages read per task, passes that read no docs). Tasks go to the check's own folder; one budget covers tasks, agents, judge, analysis, fixes and experiments ([ADR 0034](decisions/0034-check-command.md)). Ends by analysing the failures and printing the top 3 findings, unless `--no-analyze` ([ADR 0040](decisions/0040-analyze-command.md)), each with a proposed fix, unless `--no-fix` ([ADR 0041](decisions/0041-fixer.md)), and the fix's measured lift, unless `--no-verify` ([ADR 0042](decisions/0042-experiments.md)) | 2 ✓, 3 ✓ |
| LLM gateway | core | Shakedown's own model calls: structured output (AI SDK + OpenRouter), reported cost, spend limit, file cache, redacted errors ([ADR 0028](decisions/0028-llm-gateway.md)). Vertex deferred | 2 ✓ (OpenRouter) |
| Run summary | core | A failed run in brief, computed in code: counts, failed checks split into outcome and process, the product's traffic with failed requests before the first hit, docs read, a capped timeline, and the failure step by a named rule with the steps around it ([ADR 0037](decisions/0037-run-summary-and-failure-step.md)) | 3 ✓ |
| Classifier | core | Each failed run gets one of nine categories (the spec's eight plus `task_defect`, reported apart). Code rules decide first (`sandbox_error`, `host_unreachable`, `rejected_key` ([ADR 0083](decisions/0083-a-rejected-key-is-the-projects.md)), `strict_process_check`), at no cost; otherwise a model reads the summary plus the task's docs pages and the pages the agent read, capped, and code checks its citations. Untrusted text in model prompts is defused with `fenceSafe` ([ADR 0038](decisions/0038-failure-classifier.md)) | 3 ✓ |
| Findings | core | Classified runs grouped in code by category and fix target: a docs page (matched however it's written), the task for `task_defect`, the rule for `environment`, else the task as `unlocated`. One finding, one fix target, with a stable id, its root causes, runs linked at their failure step, affected tasks and confidence counts ([ADR 0039](decisions/0039-findings-by-fix-target.md)) | 3 ✓ |
| Analyzer | core + cli | `shakedown analyze [checkId]`: every run of a check summarised, failed runs classified four at a time with the task's docs, one run of each task and model in turn so a spent budget leaves no task out ([ADR 0044](decisions/0044-agents-file-for-unread-docs.md)), findings grouped, all saved to the check's `analysis.json`. Unreadable runs are listed, not fatal; without a model key only the rules run ([ADR 0040](decisions/0040-analyze-command.md)) | 3 ✓ |
| Fixer | core + cli | `shakedown fix [findingId]`: one change per finding, by category and target: anchored edits to the finding's docs page (or one the model picks), an `AGENTS.md` (also for an agent limitation whose runs never read the docs, [ADR 0044](decisions/0044-agents-file-for-unread-docs.md)), or an error message (not verifiable). The model sees the failed runs, the docs and the reference solution; code applies the edits and refuses missing or repeated quotes, uncited answers, oversize changes, copies of the task's prompt and the task's own ids or file names ([ADR 0045](decisions/0045-fixes-without-task-values.md)), with one repair. Saved to the check's `fixes.json` ([ADR 0041](decisions/0041-fixer.md)) | 3 ✓ |
| Experiments | core + cli | `shakedown verify [fixId]`: the finding's tasks re-run in a baseline and a fix arm, alternating, 5 runs per task and arm. A docs patch is served by the proxy in both arms (as read, and patched, both markdown); an `AGENTS.md` goes into the fix arm's workspace. Lift is computed in code with a 95% Newcombe interval and holds only when the interval is above 0; runs that met the fix are counted and reported, not filtered. Saved to the check's `experiments.json` ([ADR 0042](decisions/0042-experiments.md)) | 3 ✓ (no real target yet) |
| Scoring | core | Shakedown Score, in code, saved in `analysis.json` and printed first by `analyze` and `check`: the average across tasks of how often agents passed, a pass after wrong requests counting ¾, with failures blamed on the task or the sandbox left out ([ADR 0047](decisions/0047-shakedown-score.md)) | 3 ✓ |
| Report bundle | core | A check's files joined into one object for the dashboard and, later, share pages; damaged files listed as problems; a run's full record apart ([ADR 0050](decisions/0050-report-bundle-and-view-server.md)) | 4 ✓ |
| Local server | cli | `shakedown view`: a read-only JSON API with Hono on 127.0.0.1, a free port, answering only its own Host; opens the browser ([ADR 0050](decisions/0050-report-bundle-and-view-server.md)) | 4 ✓ |
| Dashboard | dashboard | Pages that take a report bundle as props; one module fetches it. All seven pages done: Overview, Tasks, Run detail, Findings, Fixes, Experiments and Compare, with `j/k`, `/`, `?` and `1`–`5` ([ADR 0051](decisions/0051-dashboard-shell.md), [ADR 0052](decisions/0052-run-detail-page.md), [ADR 0053](decisions/0053-findings-fixes-experiments-pages.md), [ADR 0054](decisions/0054-compare-and-keyboard.md)) | 4 (in progress) |
| Redactor | core | `createRedactor`: known key values (and their URL and base64 forms) → `[secret NAME]`, well-known token shapes → `[redacted token]`, emails → `[email]`, the project folder → `.` and home → `~`, sensitive header values → `[redacted]`; placeholders stay. `leaks()` is the last check for known keys ([ADR 0057](decisions/0057-redactor.md)) | 5 ✓ |
| Dashboard share mode | dashboard + cli | One build: a page whose `index.html` names a share bundle in `<meta name="shakedown-share">` reads the check and every run from that file, under its folder, and hides the check picker, Compare, the trend and command hints. `shakedown view --share <file>` serves a bundle that way locally ([ADR 0059](decisions/0059-dashboard-share-mode.md)) | 5 |
| Share service | private repo `shakedown-cloud` | Cloudflare Worker + R2: `POST /api/shares` (gzipped bundle, validated, rate- and size-limited) → link and delete token; share pages are this repo's dashboard with the meta tag; delete with the token. Public index at `/` (one row per site and model set, ranked by the score of its newest approved check) and `/sites/<host>`, plain HTML; `--public` shares wait for the maintainer's review. Contract in [ADR 0060](decisions/0060-share-api.md) | 5 (not deployed) |
| Share bundle | core + cli | `buildShareBundle`: the report and every run it links to, model calls slimmed to what the Run page shows, redacted with every known key (`knownSecrets`), then checked with `leaks()`. `shakedown share --dry-run` writes it to `.shakedown/shares/` ([ADR 0058](decisions/0058-share-bundle.md)) | 5 |
| Share client | core + cli | `uploadShare` / `deleteShare` against the API in ADR 0060: https only (http to this machine), 201 and the contract's shape required, link on the service's origin. `shakedown share` asks, uploads the preview file's bytes and saves the delete token (0600); `shakedown unshare` deletes ([ADR 0061](decisions/0061-share-upload.md)) | 5 (no default service yet) |
| Programmatic API | core | `createShakedown().check()`: what `shakedown check` does, with its own small event union mapped from the internal events, a flat report, and an `AbortSignal` that reaches model calls, docs requests and agent runs (`ABORTED`). Only it, its types and `ShakedownError` are covered by semver ([ADR 0063](decisions/0063-programmatic-api.md), [api.md](api.md)) | 6 |

## Data model

The concepts, named the same everywhere. `Target`, `Task`, `Check`, `Run`, `Trajectory` and `Verdict` are zod schemas in `schemas` ([ADR 0013](decisions/0013-data-schemas-with-zod.md)); the rest arrive with the phases that need them. Every top-level file carries `schemaVersion` (currently `1`). [`report-format.md`](report-format.md) maps files to schemas.

| Concept | One line |
|---|---|
| `Target` | What's under test: docs URL, optional `llms.txt` and OpenAPI, package and version |
| `PageMap` | The docs as read: each page's URL, title and markdown, how pages were found, and what was skipped |
| `Task` | A realistic developer request plus setup and checks |
| `Generation` | One `shakedown generate`: the docs read, every task idea and what became of it, with a reference solution per task |
| `Check` | A deterministic pass/fail assertion with evidence |
| `Rubric` | A task's criteria for the judge: what a reviewer must judge that checks can't |
| `CalibrationSet` | Passing runs with hand labels, for measuring the judge against a person |
| `Run` | One execution: task × agent × model × repeat index |
| `Trajectory` | The ordered, normalized steps of a run (messages, tool calls, shell, file edits, HTTP, errors, tokens, timing) |
| `Verdict` | pass / fail / incomplete / error, with evidence |
| `Finding` | A root cause with evidence steps and a category |
| `Fix` | A proposed patch to docs, a skill/AGENTS file, or an error message |
| `Experiment` | Tasks re-run with a fix applied; before vs after, with repeats |
| `CheckSession` | One `shakedown check`: the tasks it wrote, its runs, pass rates and docs pages read. The first part of a `Report` |
| `Report` | Everything about one check session, as a single bundle |
| `Shakedown Score` | 0–100, computed in code ([ADR 0047](decisions/0047-shakedown-score.md)) |

```
Report ─┬─ Target
        ├─ Task ──< Check
        ├─ Run ──── Trajectory ──< TrajectoryStep
        │    └───── Verdict ──< CheckResult
        ├─ Finding ──< evidence (Run, step index)
        ├─ Fix ───── Finding
        └─ Experiment ─ Fix, Runs before/after
```

## Run lifecycle

`runAll` in `core/src/orchestrator.ts` does this for each planned run, a few at a time ([ADR 0024](decisions/0024-orchestrator.md)).

0. **Plan.** Load the task folders, expand task × agent × model × repeat, sweep leftovers of crashed runs and build missing images, once for the whole batch. Create the run's folder with `meta.json`.
1. **Prepare.** Create two per-run networks: `internal` (no route anywhere) and `egress` (the proxy's alone). Every resource is labelled with the run id, host and owning pid ([ADR 0012](decisions/0012-docker-label-namespace.md), [ADR 0020](decisions/0020-run-environment.md)).
2. **Proxy.** Start the proxy container on the internal network (as `shakedown-proxy`) and the egress network, with its config (real keys) piped in on stdin. Wait for its ready line, which means its CA exists and its port accepts connections. It holds the real API keys; the sandbox never does.
3. **Sandbox.** Create the sandbox on the internal network only. Copy in the proxy's CA certificate (the only CA it trusts; the image already points `HTTP(S)_PROXY` at `shakedown-proxy`) and the task's fixtures as the workspace. Start it with placeholder keys in its environment, then commit the fixtures to a bare git repository outside the workspace, as the baseline for the diff.
4. **Agent.** Run the agent headless with the task prompt on stdin, its output capped per model call. Enforce the timeout inside the sandbox. Map its events to trajectory steps and keep the raw events ([ADR 0021](decisions/0021-opencode-adapter.md)). Streaming events and the step limit are deferred (ADR 0024).
5. **Checks.** Stop the agent. Copy the proxy's records first, so HTTP checks see only the agent's requests. Run every check inside the sandbox, in order; a check that can't run is `error`, not `fail`. Take `git diff` of the workspace.
6. **Collect.** Save the trajectory, the agent's raw output, the HTTP records and the diff, each through the run store's secret guard. HTTP exchanges stay in `http.jsonl`. Analysis places each one in the step that made it, by time and URL, when it reads the run ([ADR 0037](decisions/0037-run-summary-and-failure-step.md)).
7. **Verdict.** Turn the exit reason and check results into a verdict: `error` if our side failed or there are no checks, then `incomplete`, `fail`, `pass` ([ADR 0022](decisions/0022-checks-engine.md)).
8. **Clean up.** Remove containers and networks. This always runs: on success and error (`finally`), and on Ctrl+C, SIGTERM and SIGHUP (signal handlers). A sweep at start-up removes anything a crash or SIGKILL left behind, but only if its owning process is gone.
9. **Judge, then save.** If the judge is on and the run passed, the judge reads the run's record (no containers needed) and may turn the pass into a fail ([ADR 0032](decisions/0032-judge.md)). Write `verdict.json`, then complete `meta.json` with `endedAt`.

Why the sandbox can't bypass the proxy: it has no route out except through the proxy container. A tool that ignores `HTTP_PROXY` simply fails, rather than silently going unrecorded. Failing is safe but not harmless: the agent can't fix it, and the docs would get the blame. So the image makes the clients agents actually use honour the variables, including Node SDKs that create their own HTTP agents ([ADR 0025](decisions/0025-proxying-library-agents.md)). A DNS error for an allowed host in a trajectory points to a gap there.

## Engineering setup

| Concern | Choice | ADR |
|---|---|---|
| Monorepo | pnpm workspaces | [0002](decisions/0002-pnpm-workspaces-monorepo.md) |
| Runtime | Node 22.18 or newer (type stripping for the config file) | [0015](decisions/0015-config-loading-with-node-type-stripping.md) |
| Language | TypeScript 7, strict, ESM only | [0003](decisions/0003-typescript-7-strict-esm.md) |
| Lint/format | Biome | [0004](decisions/0004-biome-lint-and-format.md) |
| Build | `tsc -b` with project references | [0006](decisions/0006-build-with-tsc-project-references.md) |
| Tests | Vitest, colocated, build first | [0007](decisions/0007-testing-with-vitest.md) |
| CI | GitHub Actions, SHA-pinned | [0010](decisions/0010-continuous-integration.md) |
| License | Apache-2.0 | [0011](decisions/0011-license-apache-2.md) |
