# 0023. The run store: files only for now, atomic writes, a secret guard on every write

- Status: accepted
- Date: 2026-12-03
- Amends: the Phase 1 plan, which included a SQLite index (better-sqlite3 + drizzle)

## Context

Each run produces artifacts: what ran (`meta.json`), the agent's steps (`trajectory.jsonl`), its raw output, the proxy's recording (`http.jsonl`), the workspace diff and the verdict. [report-format.md](../report-format.md) already makes the files the source of truth, with a SQLite index "derived, rebuildable" on top for listing and querying.

The plan was to add better-sqlite3 and drizzle in this step. Looking at what Phase 1 needs changed that:

- Nothing in Phase 1 queries runs. Listing a few hundred runs means reading a few hundred small `meta.json` files, which takes milliseconds.
- better-sqlite3 is a native addon. On a machine without a prebuilt binary for its platform and Node version, `npm install` has to compile it, and fails without a C++ toolchain. For a CLI people install with `npx`, that's real friction.
- drizzle is an ORM. An index of two or three tables doesn't need one.
- Node 22.18+ ships SQLite (`node:sqlite`). It works on our minimum version, but is marked experimental and prints a warning.

## Decision

**Files only in Phase 1.** No index and no new dependencies. When Phases 3–4 need queries (failure analysis across runs, the dashboard), we add the index, likely with `node:sqlite` if it's stable by then. The rule stays the same: the index is derived, and deleting it loses nothing.

**Layout:** `<outDir>/runs/<runId>/` with the files in `RUN_FILES`. Run ids look like `20261203-174512-current-temperature-r0-9f2c`:

- They start with the UTC time, so they sort by when the run started.
- They name the task and repeat, so a person can read a listing.
- Four random hex characters keep two runs started in the same second apart.

`create` makes the run folder without `recursive`, so if a folder with that id already exists, it fails instead of mixing two runs.

**Atomic writes.** Every file is written to a temporary name in the same folder, flushed with `fsync`, then renamed over the target. A rename within one filesystem is atomic, so a reader, or a crash, sees the old file or the new one, never half of one. `meta.json` is written first, without `endedAt`, and rewritten last by `finish`, after `verdict.json`. A run whose `meta.json` has `endedAt` is complete; one without it is still running or crashed.

**A secret guard on every write.** The writer gets the run's real secret values and refuses to write any file that contains one. The error names the variable, never the value, and nothing is written. Placeholders mean real keys should never reach these files. This guard is for the bug we haven't found yet: it's the one place every artifact passes through before it touches the disk.

**Private by default:**

- Run folders are `0700` and files `0600`: they can hold recorded API traffic.
- The output folder gets a `.gitignore` containing `*`, so its contents are never committed, even if the project's own `.gitignore` forgets it.

**Reading is strict and versioned:**

- Every file is validated against its schema.
- A file with a higher `schemaVersion` than we know is refused with "written by a newer Shakedown … Upgrade Shakedown", rather than the schema's generic complaint.
- These failures have a new error code, `RUN_UNREADABLE` (environment).
- `list` never throws because one folder is damaged: it returns that run with its problem, and the rest normally.

## Consequences

- No native dependencies, so installing Shakedown needs no compiler.
- Listing reads every run's `meta.json` and `verdict.json`. At thousands of runs that gets slow, and that's the signal to add the index.
- Writes are synchronous. They're small and few per run, and synchronous code is simpler to reason about for "flushed before renamed". A large trajectory blocks the event loop briefly while it's written.
- `writeHttp` takes the recording's text. The orchestrator copies `http.jsonl` out of the proxy, then passes it through the writer, so it is validated and checked for secrets like every other file.
- Atomicity rests on the design: a write that crashes halfway can't be simulated cheaply in a test. The tests check what they can: no temporary files are left behind, file permissions, and that a refused write leaves the previous version untouched.
- pino (logging) and yaml (task files) were part of the same dependency request. Neither is needed here; they come up again in steps 1.10 and 1.11.
