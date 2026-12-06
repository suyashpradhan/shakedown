# 0050. The report bundle, and the local server behind `shakedown view`

- Status: accepted
- Date: 2026-12-06
- Amends: the spec's "Reads SQLite + artifacts" for the dashboard ([ADR 0023](0023-run-store.md) stays: files only)

## Context

The spec's dashboard is served by `shakedown view`: "Hono server on localhost, random free port, opens browser". Its components "accept a report bundle as props, not … fetch from local APIs directly (a thin data layer adapts)", so Phase 5's hosted share pages can render the same thing.

What's on disk for one check (ADR 0034, 0040, 0041, 0042):
- `.shakedown/checks/<checkId>/`: `check.json`, the check's own copy of its `tasks/`, and, when they ran, `analysis.json`, `fixes.json` and `experiments.json`;
- `.shakedown/runs/<runId>/`: each run's meta, verdict, trajectory, HTTP recording and workspace diff.

The five real checks saved so far give bundles of 25 to 220 KB, built in 4 to 39 ms. A single run's full record is 180 KB to 1.4 MB, mostly HTTP previews.

At Phase 4's start the user chose to read the JSON files through a Hono API, with no SQLite.

## Decision

### The report bundle

`ReportBundleSchema` (schemas) is one check's files, joined into one object:

| Field | From |
|---|---|
| `check` | `check.json` |
| `tasks` | each task folder in the check's `tasks/`: manifest and prompt |
| `analysis` | `analysis.json`, with run summaries, classifications, findings and the score; null until `shakedown analyze` |
| `fixes`, `experiments` | `fixes.json`, `experiments.json`; null when none were written |
| `problems` | each file that couldn't be read, with its message and hint |

- **Built by `readReport` in core**, from the files, on every request. Nothing is cached or indexed, so the dashboard always shows what's on disk, and deleting nothing can make it wrong.
- **A damaged file doesn't sink the report.** `fixes.json` cut short makes `fixes` null and adds a problem saying so, with the hint from ADR 0048. Only an unreadable `check.json` fails the whole report.
- **Runs are separate.** `readRunDetail` gives a run's meta, verdict, full trajectory, HTTP recording and diff (`RunDetailSchema`). A bundle with every run's record would be tens of megabytes; the Run detail page needs one at a time.
- **`listReports`** gives each check's id, URL, start time, models, run count, pass rate, score and cost, newest first, for the Overview. A check whose `check.json` can't be read is listed with its problem.
- **Ids are validated** as path-safe before any path is built. `findCheck` already uses only the id's last part, but `../elsewhere/<a real id>` would then read that real check, so the id itself is refused.

Phase 5 will take a bundle, choose which trajectories to include, and redact it before upload. The bundle is the dashboard's input today and the share file's starting point then.

### The server

- **The API is read-only JSON, GET only.**
  - `/api/reports` gives the list.
  - `/api/reports/:checkId` gives a bundle.
  - `/api/runs/:runId` gives a run.
  - `/` is a placeholder until the dashboard is built (step 4.4).
- **Errors are the `--json` error shape** (ADR 0048), with 404 for a check, run or endpoint that isn't there and 500 for a damaged file or a bug.
- **Bound to 127.0.0.1**, on a free port unless `--port` is given. Nothing on the network can reach it.
- **Only requests addressed to itself are answered.** The Host header must be `127.0.0.1:<port>` or `localhost:<port>`. A web page can get a browser to resolve its own name to 127.0.0.1 (DNS rebinding) and read the answers as same-origin. Its requests still carry its own name, so they get 403.
- **No CORS headers.** Other origins can't read answers in the usual way either.
- **Every answer is `no-store`, `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer` and `Cross-Origin-Resource-Policy: same-origin`.** The data is a project's recorded API traffic: it shouldn't be cached, framed, or embedded by another site.
- **No token.** Any process of any user on the machine can reach 127.0.0.1. The files hold only placeholders for keys (ADR 0016), and they're readable by their owner only (ADR 0023). A per-session token was offered and not chosen for now.

### The command

`shakedown view [-c config] [-p port] [--no-open]`:
- prints the address on stdout and how many checks it found on stderr;
- opens the browser with the platform's own opener (`open`, `xdg-open`, `cmd /c start`), spawned without a shell, and says so if there's none;
- runs until Ctrl+C or SIGTERM, then closes the server, closing open connections too, and exits 0. Stopping it is how it's meant to end.

It has no `--json`: it doesn't end with a result.

`check`'s final summary ends with "See every run, finding and fix in the dashboard: shakedown view", when any run ran.

### Dependencies

`hono` 4.13.23 and `@hono/node-server` 2.1.11. Neither has dependencies of its own. They load only when `view` starts the server, so other commands start in 0.19 s as before.

## Alternatives considered

- **One endpoint per file**, joined in the browser. Less code now, but the joining logic would live in the UI, and Phase 5 needs the joined object anyway.
- **Every run's record inside the bundle.** One request, but up to tens of megabytes per check, most of it never looked at.
- **A SQLite index.** Nothing here queries across checks: the list reads five small files in milliseconds. ADR 0023's rule holds: add an index when listing gets slow.
- **Fail the report on any damaged file.** A cut-short `fixes.json` would hide a good analysis. Listing the problem keeps the rest visible and says what to do.
- **Compute a score for old analyses.** The five saved analyses predate the score, so their listing shows `null`. Computing it on the fly would show a number that isn't in any file. `shakedown analyze` writes it, and the dashboard can say that.
- **The `open` npm package.** Another dependency for one spawn per platform.

## Consequences

- The dashboard (4.4) fetches a bundle and passes it to components as props. A share page can pass an uploaded bundle instead.
- Error messages in the API include local paths, as the CLI's do. That's fine locally. The Phase 5 redactor has to remove them from anything uploaded.
- `openBrowser` isn't covered by automated tests: it would open a real browser. It hasn't been checked by hand yet either: the server was tried with `--no-open`.
