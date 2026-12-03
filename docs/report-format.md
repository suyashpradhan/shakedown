# Report and artifact formats

**Status: draft.** The formats below are the plan. They become a contract at v0.1.0, and from then on breaking changes bump `schemaVersion`. The zod schemas in `@shakedown-dev/schemas` are the source of truth; this page describes them for humans.

## Versioning

- Every JSON file and every JSONL line Shakedown writes carries `"schemaVersion": <integer>`. The current value is `1` (`SCHEMA_VERSION` in `@shakedown-dev/schemas`).
- Readers must reject files with a higher version than they understand, with a message saying which Shakedown version can read them. Older versions are migrated on read.
- Additive changes (a new optional field) don't bump the version. Removing, renaming or changing the meaning of a field does.

## Local layout (planned, Phase 1)

Everything lives under `.shakedown/` in the user's project. It's ignored by git (it can contain recorded HTTP traffic) and safe to delete.

```
.shakedown/
├─ index.db                    # SQLite index; derived, rebuildable from the files below
├─ tasks/                      # generated tasks awaiting review (Phase 2)
└─ runs/
   └─ <runId>/
      ├─ meta.json             # what ran: task version hash, agent + version, model id,
      │                        #   config hash, Shakedown version, start/end, exit reason
      ├─ trajectory.jsonl      # normalized steps, one per line, in order
      ├─ agent-raw.jsonl       # the agent's raw event stream, kept for debugging adapters
      ├─ http.jsonl            # every request/response through the proxy (placeholder keys,
      │                        #   never real ones; large bodies truncated)
      ├─ workspace.diff        # git diff of the workspace against the task's fixtures
      ├─ checks.json           # each check: pass/fail and its evidence
      └─ verdict.json          # pass | fail | incomplete | error, with reasons
```

The files are the source of truth. SQLite only indexes them for fast listing and querying, so deleting `index.db` loses nothing.

**Reproducibility rule:** `meta.json` must contain enough to re-run the same configuration: task version hash, agent version, model id, config hash and Shakedown version.

## Report bundle (planned, Phase 5)

A single portable file describing one check session: targets, tasks, run summaries, selected trajectories, findings, fixes, experiments and the score. It's the input for the dashboard's components and for hosted share pages.

Before any export or upload, the bundle goes through the redactor, which removes API keys, tokens, emails and local file paths. The user sees exactly what will be uploaded and confirms it first.
