# 0059. The dashboard's share mode, and `shakedown view --share`

- Status: accepted
- Date: 2026-12-06
- Builds on: [ADR 0051](0051-dashboard-shell.md) (pages take a bundle as props; one module fetches), [ADR 0055](0055-dashboard-smoke-test.md) (smoke test), [ADR 0058](0058-share-bundle.md) (the share bundle)

## Context

A shared check will be shown by the share service (step 5.4) with the dashboard's own pages, which stay open source in this repository. Locally the dashboard asks `shakedown view`'s API for each check and run. A share page has one file instead: the share bundle, holding the check and every run its pages link to.

Some of what the local dashboard shows means nothing to someone reading a shared report: the picker of other saved checks, Compare (two checks), the trend across checks, and the hints to run `shakedown analyze`, `fix` or `verify`.

## Decision

### One build; the page names its bundle

The same built dashboard serves both. Whatever serves a share page adds one tag to `index.html`:

```html
<meta name="shakedown-share" content="/s/<id>/bundle.json" />
```

At start the dashboard reads it (`readSource` in `source.ts`):
- no tag: the local API, as before;
- a tag: a **share source**, which fetches that one file on first use and answers every question from it: the check, its one listing entry, each run. A failed fetch is tried again next time, not kept.

The pages live under the bundle's folder: `/s/<id>/bundle.json` gives `/s/<id>/checks/<checkId>/…`, through the router's `basepath`. The path form matters: the Run page uses `#S5` fragments for steps, so hash routing was out.

The share source answers like the API does, with the same `ApiError`s:
- another check id: "this shared report holds check X, not Y";
- a run in `omitted.unreadableRuns`: "this run wasn't included in the shared report", with the hint that its files were missing when it was shared;
- any other run: "this shared report has no run X".

`fetchShare` checks only `kind` and `schemaVersion`. The server that stores a bundle validates it in full (`view --share` with `ShareBundleSchema`; the share service in 5.4), and the dashboard has no zod.

### What a share page changes

- The header says "Shared report", and a line under it says when and with which version it was made, and what was redacted and left out.
- No check picker, no Compare link. `/compare` says Compare needs two checks.
- No trend on the Overview ("Not available for a single shared check.").
- Every "run `shakedown …`" hint is wrapped in `LocalOnly`, which renders nothing on a share page. The sentence before it still says the state ("This check hasn't been analysed yet.").

Everything else is the same pages with the same props.

### `shakedown view --share <file>`

Serves one share bundle exactly as a share page would, on 127.0.0.1:
- the file is read with `readShareBundle` (the share schema); a missing or wrong file is a usage error that points to `shakedown share --dry-run`;
- `/bundle.json` is the bundle, and `index.html` carries the meta tag, so the pages live at the root;
- there is no API, so nothing else from `.shakedown/` is served;
- no config is read, and `--config` with it is a usage error.

It's how the user sees the page before uploading, and how the smoke test drives share mode in a real browser.

## Alternatives considered

- **A separate share build**, with the data source chosen at build time. Two outputs to build, size and test, for one `if`.
- **The bundle inlined in the HTML.** One request, but a 4 MB HTML page, and JSON inside a `<script>` needs careful escaping or a looser CSP.
- **Show share pages exactly like local ones.** The hints would tell a reader to run commands on a machine they don't have, and the picker and Compare would be empty.
- **Hash routing for share pages.** Simpler for the server, but it collides with the `#S5` step links.

## Consequences

- The share service (5.4) only serves static files: the dashboard's assets, `index.html` with the tag added, and the bundle. It renders nothing.
- A new hint to run a command must be wrapped in `LocalOnly`. A test renders every tab, in each state that shows a hint locally, as a share page, and fails if any `shakedown <command>` appears.
- Pages read the mode from context only through `LocalOnly`; they still take the bundle as props.
- The smoke test now starts two servers: `view` on the made-up output, and `view --share` on its share bundle.
