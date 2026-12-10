# Report and artifact formats

**Status: draft.** The formats below are the plan. They become a contract at v0.1.0, and from then on breaking changes bump `schemaVersion`. The zod schemas in `@shakedownhq/schemas` are the source of truth; this page describes them for humans.

## Versioning

- Every JSON file Shakedown writes carries `"schemaVersion": <integer>`. The current value is `1` (`SCHEMA_VERSION` in `@shakedownhq/schemas`). JSONL lines don't repeat it: one Shakedown writes a whole run folder, so the version in `meta.json` covers its JSONL files ([ADR 0013](decisions/0013-data-schemas-with-zod.md)).
- Readers must reject files with a higher version than they understand, with a message saying which Shakedown version can read them. Older versions are migrated on read.
- Additive changes (a new optional field) don't bump the version. Removing, renaming or changing the meaning of a field does.
- Readers drop keys they don't know, so a file from a newer Shakedown that only added fields still reads.

## Local layout (planned, Phase 1)

Everything lives under `.shakedown/` in the user's project. It's ignored by git (it can contain recorded HTTP traffic) and safe to delete.

```
.shakedown/
├─ .gitignore                  # "*": nothing here is ever committed
├─ index.db                    # SQLite index (Phase 3/4); derived, rebuildable from the files below
├─ cache/llm/                  # cached model answers, one file per request (ADR 0028)
├─ generated/
│  └─ <generationId>/          # one `shakedown generate` (ADR 0031)
│     ├─ generation.json       # every task idea: accepted or rejected, why, run ids
│     ├─ review.json           # a person's keep/delete decisions (`shakedown review`)
│     ├─ pages.json            # the page map the tasks were written from
│     ├─ attempt-<n>/tasks/<id>/            # each version of each task that was run
│     ├─ attempt-<n>/solutions/<id>.json    # its reference solution (never in a task folder)
│     └─ runs/<runId>/         # sandbox runs of the reference solutions, same layout as below
├─ checks/
│  └─ <checkId>/               # one `shakedown check` (ADR 0034)
│     ├─ check.json            # what ran, and what it adds up to
│     ├─ analysis.json         # why runs failed, grouped into findings (ADR 0040)
│     ├─ fixes.json            # a proposed fix per finding (ADR 0041)
│     ├─ experiments.json      # each fix's measured lift (ADR 0042)
│     └─ tasks/<id>/           # the tasks this check wrote (never ./tasks)
└─ runs/
   └─ <runId>/
      ├─ meta.json             # what ran: task version hash, agent + version, model id,
      │                        #   config hash, Shakedown version, start/end, exit reason
      ├─ trajectory.jsonl      # normalized steps, one per line, in order
      ├─ agent-raw.jsonl       # the agent's raw event stream, kept for debugging adapters
      ├─ http.jsonl            # every request/response through the proxy (placeholder keys,
      │                        #   never real ones; large bodies truncated)
      ├─ workspace.diff        # git diff of the workspace against the task's fixtures
      └─ verdict.json          # pass | fail | incomplete | error, with reasons,
                               #   each check's result and evidence, and the judge's answer
```

The files are the source of truth. SQLite will only index them for fast listing and querying, so deleting `index.db` loses nothing. Phase 1 has no index: listing reads each run's files ([ADR 0023](decisions/0023-run-store.md)).

Run ids look like `20261203-174512-current-temperature-r0-9f2c`: UTC start time, task, repeat, and four random hex characters. Every file is written atomically (temporary file, `fsync`, rename) with permissions `0600` in a `0700` folder. `meta.json` is written first without `endedAt` and rewritten last; a run whose meta has `endedAt` is complete.

**Reproducibility rule:** `meta.json` must contain enough to re-run the same configuration: task version hash, agent version, model id, config hash and Shakedown version.

## Schemas (Phase 1)

Each file maps to one schema in `@shakedownhq/schemas`:

| File | Schema | Notes |
|---|---|---|
| `meta.json` | `RunMetaSchema` | `endedAt` and `exitReason` are absent while a run is in progress or if Shakedown crashed. `exitReason`: `completed`, `timeout`, `max_steps` (the task's step limit, counted in model calls), `aborted` (the run's spend limit, or a stop), `infra_error` ([ADR 0046](decisions/0046-step-and-spend-limits-per-run.md) for the limits). `infra_error` covers the model provider failing, OpenCode exiting non-zero or in the middle of the agent's turn, and the computer sleeping during the run; the verdict's reasons say which ([ADR 0043](decisions/0043-runs-cut-short.md)). `experiment` (`id`, `fixId`, `arm` `baseline` or `fix`) is set on an experiment's runs ([ADR 0042](decisions/0042-experiments.md)), whose ids carry `-baseline-` or `-fix-` after the repeat |
| `trajectory.jsonl` | `TrajectoryStepSchema` | One step per line, discriminated by `kind`: `message`, `reasoning`, `tool_call`, `tool_result`, `shell`, `file_edit`, `http`, `error`, `usage`. `index` starts at 0 with no gaps |
| `http.jsonl` | `HttpExchangeSchema` | Written by the proxy ([ADR 0018](decisions/0018-recording-proxy.md)). `category` is `llm` (the agent's model provider), `target` (the product under test) or `other`. `blocked` is set when a guard refused the request. `served` (`label`, the experiment's arm) is set when the proxy answered with a page itself instead of fetching it ([ADR 0042](decisions/0042-experiments.md)). `secrets` names keys whose placeholder appeared: `swapped` (real value sent) or `withheld` (host outside the key's scope, or plain HTTP). Bodies are previews: `{ text, totalBytes, truncated }`, binary bodies as `<N bytes of binary data>`. Requests appear as the agent sent them, with placeholders; no real key value is ever written |
| `generation.json` | `GenerationSchema` | One per `shakedown generate`. Each task idea is `accepted` (with `taskDir`, an absolute path) or `rejected` at `generate` (broke a rule) or `prove` (its solution failed in the sandbox), with `problems`, `runIds`, `repaired`, `docsPages` and `whyDocsNeeded`. `promptLeaks`, when present, lists code-shaped names the prompt gives away that the docs should teach ([ADR 0077](decisions/0077-prompts-must-not-name-what-the-docs-teach.md)). `costUsd` is model spend |
| `check.json` | `CheckSessionSchema` | One per `shakedown check`. `generationId` (its `generated/` record), `tasksRequested`, `tasksAccepted`, `unproved` (task ideas whose reference solution, written from the docs, failed when it ran: `taskId`, `title`, `docsPages`, `whyDocsNeeded`, and `refused`, the first request the product refused in its last proof run, with `method`, `endpoint` (ids as `{id}`), `status`, `code` and `message`; absent when none, [ADR 0079](decisions/0079-pilot-findings.md)), `models`, `repeats`, `judge`, `budgetUsd`, `costUsd` (`generation`, `agents`, `judge`, `analysis` when the check analysed its failures, `fixes` when it wrote fixes, `verify` when it ran experiments, `total`). `runs`: each `runId`, `taskId`, `model`, `status` and `docsPagesRead`. `tasks`: per task, counts by status, `passRate`, mean `docsPagesRead`, `passedWithoutDocs` and `promptLeaks` when the prompt gives away names the docs should teach, the same three over the whole check, `skippedRuns` and `stopReason`. Rates and averages leave out `error` runs and are `null` with nothing to count ([ADR 0034](decisions/0034-check-command.md)) |
| `analysis.json` | `CheckAnalysisSchema` | One per check, rewritten by each `shakedown analyze` ([ADR 0040](decisions/0040-analyze-command.md)). `classifierModel` (`null` when only the rules ran), `docsShown` (the classifier saw the generation's page map), `costUsd`. `summaries`: one `RunSummary` per readable run, with its steps as events, the failure step, and `http.failedBeforeFirstHit` and `http.blockedBeforeFirstHit` ([ADR 0037](decisions/0037-run-summary-and-failure-step.md)). `http.specProbes` counts refused GETs to discovery paths (`/openapi.json`, `/api-docs`, `/health`, a bare `/api/v1`), which aren't in `failed` or `failedBeforeFirstHit`. A pass has `recoveredErrors` when the API refused a request (400, 405, 406, 412, 415, 422, 428) before a later one to the same endpoint succeeded: `method`, `endpoint`, `status`, `code`, `message`, `step`, and the docs `page` most likely to cover it ([ADR 0079](decisions/0079-pilot-findings.md)). A pass that worked around wrong docs has `workedAround`: the agent's `quote`, the `sourceFile` it read, the docs `page` it most likely means, the `step`, and a `sourceExcerpt` (the start of what the source read printed) ([ADR 0078](decisions/0078-passes-that-worked-around-the-docs.md)). `classifications`: per failed run, `classified` (category, confidence, `source` `rule` or `model`, root cause, evidence labels, `docsPage`) or `skipped` with a `reason` ([ADR 0038](decisions/0038-failure-classifier.md)). `findings`: grouped by category and fix target, each with a stable `id`, root causes, runs at their failure step and per-task counts ([ADR 0039](decisions/0039-findings-by-fix-target.md)). Worked-around passes are findings too, category `docs_contradict_code`, rule `worked_around`, with the agent's quote as the root cause; they're not in `classifications`, which holds failed runs only. So are recovered errors: category `docs_gap`, rule `recovered_error`, with the API's error as the root cause ([ADR 0079](decisions/0079-pilot-findings.md)). `unreadable`: runs whose files couldn't be read, with the reason. `score`: the Shakedown Score, or `null` when no run could be counted: `value` (0 to 100), runs `counted`, `passed`, `guessed` (passed after wrong requests, counted 3/4) and `workedAround` (passed by working around wrong docs, counted 1/2; absent before 0.3), `leftOut` (`errors`, `taskDefect`, `environment`), `unclassified` failures counted, and `tasks` and `models` each with their own value ([ADR 0047](decisions/0047-shakedown-score.md)). Absent from analyses saved before it |
| `fixes.json` | `CheckFixesSchema` | One per check, updated by each `shakedown fix` ([ADR 0041](decisions/0041-fixer.md)). `fixes`: one record per finding, in finding order. `proposed`: `id` (the finding's id plus `-patch`, `-agents` or `-error`), `change` (a `docs_patch` with `pageUrl`, `pageHash`, anchored `edits` and a unified `diff`; an `agents_file` with its `content`; or an `error_message` with `request`, `current` and `proposed`), `verifiable`, `summary`, `rationale`, `evidence` labels, `unknownCitations`, `model`, `costUsd`, `cached`, `attempts`. `rejected`: the `problems` code found in both answers. `skipped`: the call failed or the budget ran out. `not_fixable`: the category's fix isn't in the docs, with the `reason` |
| `experiments.json` | `CheckExperimentsSchema` | One per check, updated by each `shakedown verify` ([ADR 0042](decisions/0042-experiments.md)). `experiments`: one record per verified fix, in fix order. `measured`: `experimentId`, `fixId`, `findingId`, `kind`, `models`, `repeats` (per task, model and arm), `sameTasks` (true: the finding's own tasks), `measure` (`pass`, or `pass_without_workaround` for a `docs_contradict_code` finding, where `passed` counts only passes that didn't work around the docs; [ADR 0078](decisions/0078-passes-that-worked-around-the-docs.md); or `pass_without_recovered_error` for a finding with recovered errors, where `passed` counts only passes that didn't hit them; [ADR 0079](decisions/0079-pilot-findings.md)), per-task and total tallies for `baseline` and `fix` (`passed`, `counted` (errors left out), `errors`, `reached` (runs that met the arm's version of the fix) and `runIds`), `lift` (`baselineRate`, `fixRate`, `lift`, `low`, `high` and `confidence` 0.95, Newcombe's interval; `null` when an arm has nothing counted), `outcome` (`improved`, `worse` or `inconclusive`), `reliable`, `costUsd`, `startedAt`, `endedAt`, `stopReason`. Every record has `fixHash`, the hash of the fix's change it's about: a fix written again keeps its id, and a record with another hash belongs to the earlier version ([ADR 0042](decisions/0042-experiments.md) amendment). `not_verifiable`: an error-message fix. `skipped`: not run, with the `reason` |
| `review.json` | `GenerationReviewSchema` | `reviews`: per accepted task, `taskId`, `decision` (`keep` or `delete`; delete removed the task's folder), optional `note`, `reviewedAt`. Skipped tasks are absent ([ADR 0035](decisions/0035-task-review.md)) |
| `pages.json` | `PageMapSchema` | The docs as read: each page's URL, title, markdown, `format` (`markdown`, `html` or `openapi`) and hash, how pages were found, and what was skipped and why ([ADR 0029](decisions/0029-docs-reader.md), [0036](decisions/0036-llms-txt-and-openapi-pages.md)) |
| `solutions/<id>.json` | `ReferenceSolutionSchema` | `files` (`path`, `content`) and `commands`, run in order by a scripted agent |
| `verdict.json` | `VerdictSchema` | `status` plus `reasons` and one `CheckResult` per check (`pass`, `fail` or `error`, with `evidence`). `error` means the check couldn't run, not that the agent failed it. `judge` is present when the judge read the run (checks passed, judge on): `judged` with `model`, `criteria` (each `id`, `criterion`, `answer` `met`/`not_met`/`unsure`, `rationale`, `evidence` labels such as `S12`, `H3`, `file:index.js`), `unknownCitations`, `costUsd` and `cached`; or `skipped` with a `reason` ([ADR 0032](decisions/0032-judge.md)) |

Task files are written by people, so their schemas (`TaskManifestSchema`, `CheckSpecSchema`) reject unknown keys: a typo fails loudly. The check types are `fileExists`, `fileContains`, `commandSucceeds`, `commandOutputMatches`, `httpRequestMade` and `noHttpErrorsFrom`. They are data, not code, so a generated task can't run code on the host. They run inside the sandbox; [ADR 0022](decisions/0022-checks-engine.md) gives each check's exact rules.

`checks.json` from the layout above is folded into `verdict.json`: the check results are the evidence for the verdict, and one file means they can't disagree.

## Calibration set

`calibration/` at the repository root is the judge's calibration set ([calibration.md](calibration.md), [ADR 0033](decisions/0033-calibration.md)). Unlike `.shakedown/`, it's committed.

```
calibration/
├─ set.json          # the runs and how each was made
├─ labels.json       # a person's answers, from `shakedown label`
├─ report.json       # the last `shakedown calibrate`
├─ runs/<id>/        # each run's record: meta, trajectory, verdict, workspace.diff
│                    #   (no lockfiles), http.jsonl (no bodies, no headers); no agent-raw
└─ tasks/<taskId>/   # each task as it was when the runs were made
```

| File | Schema | Notes |
|---|---|---|
| `set.json` | `CalibrationSetSchema` | `runs`: each `id` (`c01`…, in an order unrelated to origin), `taskId`, `origin` (`agent`, `reference` or `planted`), `sourceRunId`, `note` (how it was made) and `expected` (criterion id → `met`/`not_met`, what it was built to be; empty for agent runs) |
| `labels.json` | `LabelsSchema` | `labels`: per run, `runId`, `labelledAt` and `criteria` (`id`, `answer` `met`/`not_met`, optional `note`). A skipped criterion is absent |
| `report.json` | `CalibrationReportSchema` | `model`, `runs` judged, `notJudged`, `runLevel` and `criterionLevel` (each `n`, `agreement`, `kappa` (null when undefined), `falseFails`, `misses`), `unsure`, `disagreements` (`runId`, `criterionId`, `human`, `judge`, `rationale`), `labelMismatches` (`runId`, `criterionId`, `expected`, `human`) and `costUsd` |

## Report bundle

One check's files joined into one object, `ReportBundleSchema` ([ADR 0050](decisions/0050-report-bundle-and-view-server.md)). `shakedown view` builds it from the files on every request, and the dashboard's components take it as props. Phase 5's share pages will take the same object from an uploaded file.

| Field | Contents |
|---|---|
| `schemaVersion`, `checkId` | |
| `check` | `check.json` |
| `tasks` | Each task in the check's `tasks/` folder: `manifest` (`task.yaml`) and `prompt` (`prompt.md`), sorted by id |
| `analysis` | `analysis.json`, or `null` before `shakedown analyze` |
| `fixes` | `fixes.json`, or `null` |
| `experiments` | `experiments.json`, or `null` |
| `outdatedExperiments` | Fix ids whose experiment isn't about the fix now in `fixes.json`: the fix was written again since, or is gone. Decided by the CLI's rule (`experimentFor`), so the dashboard doesn't hash fixes ([ADR 0053](decisions/0053-findings-fixes-experiments-pages.md)) |
| `problems` | Each file that couldn't be read: `file` (e.g. `fixes.json`, `tasks/<id>`), `message`, `hint`. That file's field is `null`; the rest still reads |

A run's full record is a separate object, `RunDetailSchema`: `runId`, `meta`, `verdict` (absent if it never finished), `trajectory`, `http` and `diff` (the text of `workspace.diff`, empty when nothing changed).

The list of checks is `ReportListingSchema`: `checkId`, and, when `check.json` reads, `startUrl`, `startedAt`, `models` (ids), `runs`, `passRate`, `score` (`null` when not analysed or saved before the score existed) and `costUsd` (the total). Otherwise `problem` says why.

## Share bundle

What `shakedown share` uploads, `ShareBundleSchema` ([ADR 0058](decisions/0058-share-bundle.md)). `shakedown share --dry-run` writes it to `.shakedown/shares/<checkId>.json` (pretty-printed, mode `0600`), and the upload sends the same bytes gzipped.

| Field | Contents |
|---|---|
| `schemaVersion` | `1` |
| `kind` | `"shakedown-share"` |
| `createdAt`, `shakedownVersion` | When and by which version it was built |
| `report` | The check's report bundle, as above |
| `runs` | Each run the report links to, as `RunDetailSchema`: the check's runs, then each measured experiment's baseline and fix runs, once each. Requests to the model provider (`category: "llm"`) keep `id`, `startedAt`, `durationMs`, `request.method/url/host`, `response.status` and `secrets`; their bodies and headers are dropped (`headers: {}`) |
| `omitted` | `modelTraffic` (`true`), `registryBodies` (`true`: package registries' response bodies are left out; their metadata lists package authors' emails by the thousand. Absent before 0.3), and `unreadableRuns`: runs the report names whose files couldn't be read |
| `redaction` | How many strings the redactor replaced: `secret`, `token`, `header`, `email`, `path` |

Every string in `report` and `runs` has passed through the redactor ([ADR 0057](decisions/0057-redactor.md)).

**What redaction changes.** Strings only: the shapes above stay, so a redacted file parses with the same schemas.

| Found | Becomes |
|---|---|
| A key Shakedown knows (model key, config `secrets`), also URL- or base64-encoded | `[secret NAME]` |
| A well-known token shape (Stripe, OpenRouter/Anthropic/OpenAI, GitHub, AWS, Google, Slack, JWT, private key block) | `[redacted token]` |
| The credential after `Bearer` or `Basic` | `Bearer [redacted token]` |
| The value of `authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `x-api-key`, `api-key`, `x-auth-token` | `[redacted]` |
| An email address | `[email]` |
| The project folder / the rest of the home folder | `.` / `~` |

Kept: the sandbox's placeholders (`…shakedownPlaceholder<hex>`), alone or behind a scheme, and docs stand-ins like `YOUR_API_KEY`. A preview's `totalBytes` still describes the original text.

