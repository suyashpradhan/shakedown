# 0058. The share bundle, and `shakedown share --dry-run`

- Status: accepted
- Date: 2026-12-06
- Builds on: [ADR 0050](0050-report-bundle-and-view-server.md) (report bundle, run detail), [ADR 0052](0052-run-detail-page.md) (what the Run page shows of model calls), [ADR 0057](0057-redactor.md) (the redactor)

## Context

`shakedown share` will upload a check so a share page can show it with the dashboard's own pages. The user chose to upload the report and every run (Phase 5's start), and that the user reads exactly what would go before anything is uploaded.

Measured on the saved checks, with every run the report links to:

| Check | Runs | As JSON | Gzipped | Of which model-provider traffic |
|---|---|---|---|---|
| Entur | 36 + 20 experiment runs | 86.0 MB | 15.5 MB | 83.2 MB |
| esimadvice | 12 | 13.7 MB | 3.6 MB | 8.1 MB |
| EyeWall | 24 | 16.5 MB | 3.6 MB | 11.2 MB |

Most of that is the agent's requests to its model provider. Each one carries the whole conversation so far. The Run page shows none of it: only each call's method, URL, status and time (ADR 0052).

## Decision

### What the bundle holds

`ShareBundleSchema` in `schemas`:
- `kind: "shakedown-share"`, `createdAt`, `shakedownVersion`;
- `report`: the check's `ReportBundle`;
- `runs`: the check's runs, then each measured experiment's baseline and fix runs, each once;
- `omitted`: `modelTraffic: true`, and `unreadableRuns` (runs the report names whose files couldn't be read; the rest still go);
- `redaction`: how many strings of each kind the redactor replaced.

### Model calls keep what the Run page shows

A request to the model provider keeps its method, URL, host, status, timing and the names of keys it used. Its bodies and headers are dropped. On Entur that's 86 MB down to 4.0 MB as written (pretty-printed), 0.6 MB gzipped. The agent's full prompts never leave the machine, and the share page loses nothing it would show. Requests to the product under test are kept whole, redacted.

### Redacted, then checked

`buildShareBundle` reads the check and its runs, slims model calls, and passes everything through the redactor (ADR 0057). It is given:
- the home folder and the project folder (the config's folder);
- every known secret from `knownSecrets`:
  - each key the config uses, from the shell or `.env`, **live keys included** (refusing to run with a live key doesn't make it safe to upload);
  - every other value in `.env` at least 8 characters long. `.env` holds secrets by convention, and shorter values like `1` would match everywhere.

The result is parsed with the schema, and then `leaks()` looks for every known value in every string. If any remains, it throws `INTERNAL` and nothing is written.

### `--dry-run` writes the file to read

`shakedown share [checkId] --dry-run`:
- writes `.shakedown/shares/<checkId>.json`: pretty-printed, readable, owner-only (`0600`), git-ignored with the rest of `.shakedown/`;
- prints the run count (from the check and from experiments), both sizes, what was redacted by kind, and what was left out;
- ends with "Nothing was uploaded."

The upload (step 5.5) will send these same bytes, gzipped, so what the user read is what goes. Until then, `share` without `--dry-run` is a usage error that points to `--dry-run`.

## Alternatives considered

- **Keep the model traffic.** 86 MB for one check, 15.5 MB gzipped, slow to upload and costly to store, for data no page shows, and the most private part of a run.
- **Only the runs a finding cites.** Smaller, but Tasks and Experiments link to every run, and a share page with dead links reads as broken.
- **A compact file.** About a third smaller on disk, but the point of the file is to be read before uploading. Gzip removes most of the difference on the wire.
- **Print the preview without writing a file.** Nothing to clean up, but then the user can't check the exact contents.

## Consequences

- Before compression, a share bundle is a few MB per check: product responses (up to 64 KB previews each) are now the bulk. The upload limit will be set with the share service (5.4).
- `.shakedown/shares/` holds one file per check shared or previewed. A later preview replaces it.
- Every `.env` value of 8 characters or more is kept from leaving, so a long non-secret value there (a URL, say) is redacted too. That's harmless.
- Experiment runs whose files were deleted are listed in `omitted.unreadableRuns`, so the share page can say why a link has nothing behind it.

## Amendment (2026-12-06, step 5.7 review)

A `.env` value that's only an address is no longer treated as a secret. That's a lower-case hostname, or an http(s) URL with no user name, password, query, fragment or path segment over 15 characters (`isPlainAddress`).

- **Why:** it appears in every URL to that site. Replacing it broke fields that must be URLs, and `share` crashed with a raw schema error. This was confirmed on a real check with the docs host as the value.
- **What still counts as a secret:** a URL with credentials, a query or a token-length path segment (a webhook URL, say), and every config key, whatever its value.
- **If redaction still breaks the bundle's shape,** `share` stops with `SHARE_FAILED`, naming the fields and the key, and writes nothing. If no key is to blame, it's an internal error.
