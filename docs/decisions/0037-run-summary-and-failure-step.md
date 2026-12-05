# 0037. Run summaries and the failure step, in code

- Status: accepted
- Date: 2026-12-04

## Context

Phase 3 explains why runs fail. The first part of that is two questions about each run:

1. **What happened**, in a form small enough for a model (the classifier, 3.4) and for clustering (3.5). A trajectory runs to dozens of steps, plus HTTP records and a diff. The judge's evidence (ADR 0032) caps a run at about 25,000 tokens, which is too much to send for every failed run of a check.
2. **Where it went wrong:** the step a finding should point at, so a person can open the run at that step and a fix can be tied to what the agent saw there.

The first real check (esimadvice.com) added a requirement. All four failed runs had done the work and failed only a check on *how* they did it (ADR 0030). A summary has to make that visible, or every later step blames the docs for a broken test.

Two facts about the data shaped the design:
- **The proxy's records aren't in the trajectory.** No `http` steps are written (architecture.md put that off "until analysis needs it"), so a request has to be matched to the step that made it.
- **OpenCode makes calls in parallel.** In the real run, two `webfetch` calls started in the same second and their requests reached the proxy in the opposite order. Time alone can't tell which request came from which call.

## Decision

`core/src/analyze/summary.ts`: `summarizeRun({ meta, verdict, manifest, steps, http })` returns a `RunSummary`. `loadRunSummary(store, runId, manifest)` reads the run first. **No model is called.** The summary is computed from the run's files, so it is free, the same every time, and covered by unit tests.

**Placing requests in steps.** A request belongs to the latest tool call or shell command that started at or before it, allowing 250 ms of clock skew between the proxy and the sandbox. When several calls started within 5 seconds of that latest call (calls in parallel), the one whose input names the request's URL wins. The match is on host, path and query, and must end at a path boundary, so `/api` doesn't match a call for `/api-docs`. A request made by the agent's own program falls to the shell step that ran it, because that step's time is when it started. On the real run, all four of the agent's guesses landed on the calls that made them.

**What the summary holds:**
- the run (task, model, repeat, status, exit reason, duration, cost from the usage steps) and counts (steps, tool calls, shell commands, failed commands, tool errors, file edits);
- **failed checks, each marked outcome or process.** Outcome checks look at the result: files, command success, output. Process checks look at how it was reached: `httpRequestMade`, `noHttpErrorsFrom`. `onlyProcessFailed` is true when checks failed and every one was a process check. That is the esimadvice case: the work may be fine;
- **the product's traffic** (model calls left out): requests, failed, blocked, and `failedBeforeFirstHit`, the failed or blocked requests before the first one an `httpRequestMade` check accepts. This measures how much guessing it took to find the right call: 4 on the real price-index run. It is null when the task has no such check or nothing satisfied one. `blockedBeforeFirstHit` says how many of them the sandbox blocked (added by ADR 0047, which leaves them out of the Shakedown Score);
- **docs read,** by the rules of `docsPagesRead` (ADR 0036), and whether the `llms.txt` or an OpenAPI document was among them;
- **a timeline** of the events that matter, by step: failed and blocked requests, failed commands, tool errors, docs read, the **first hit** for each HTTP check, file edits, agent errors, and the final message. At most 40 events are kept: the first quarter and the last three quarters, with a count of what's left out of the middle. Each event's text is one line of at most 240 characters.

**The failure step,** for `fail` and `incomplete` runs. Named rules, the first that applies wins:

| Rule | When | Step |
|---|---|---|
| `agent_error` | The agent reported an error | That step |
| `ran_out` | Time or steps ran out | The first trouble after the last file edit, else the last step |
| `wrong_request` | An `httpRequestMade` check failed and the agent called that host | Its last request there: the closest it came |
| `missing_request` | The same check failed and the agent never called the host, or every call was blocked | The final message, or the first blocked request |
| `bad_output` | An outcome check failed | The agent's last command, if it failed after the last edit; else the last edit of the file the check looks at; else the final message ("never wrote it") |
| `process_only` | Only `noHttpErrorsFrom` failed | Its first failed request |
| `unlocated` | Nothing above applies, e.g. only the judge objected | The last step |

HTTP rules come before `bad_output` because a wrong request is upstream of wrong output: if the agent called the wrong endpoint, the output is wrong as a consequence. Each failure step also gives `firstTrouble`, the first failed request, failed command or tool error in the run, which may be earlier, and `context`: up to three evidence lines on each side, in the judge's step format (`[S12] tool webfetch: …`), so the classifier can cite steps the same way.

**Not saved yet.** The summary is computed when needed. Its zod schema and file come with `shakedown analyze` (3.6), when there is something to save it next to.

## Alternatives considered

- **A model writes the summary and picks the failure step.** It would read the run more flexibly, for example noticing that a message reveals a wrong assumption. But it costs money on every failed run, varies between calls, and needs the same calibration the judge needs (ADR 0033). The classifier is the step that needs judgment, and it will read this summary. Mechanical facts (what failed, where, how often) should come from code.
- **Merging HTTP records into the trajectory when the run is saved** (as architecture.md planned). It would fix the order once, but the proxy and the agent write separately and finish at different times, so matching at save time is the same problem as matching now. It would also rewrite a file that is the agent's own record. Placing at read time keeps both files as recorded, and the rule can improve without migrating saved runs.
- **Placing requests by time only.** It's wrong for parallel calls, which the first real run had.
- **Matching tool calls to requests by URL only.** Programs make requests their shell command doesn't name (`node index.js`), so time is needed as the fallback.
- **One failure step only.** Where trouble started and where it became fatal often differ. A guessed 404 at S3 doesn't sink a run that later passes its outcome checks. Keeping both lets the classifier tell exploring from failing.

## Consequences

- On the real esimadvice check, all four failed runs come out as `onlyProcessFailed`, rule `process_only`, step = the first `/api` 404, with 3 or 4 failed requests before the first hit. That matches what reading the runs by hand found.
- The classifier (3.4) gets a small, typed summary with citable steps instead of a whole trajectory. Clustering (3.5) can group runs by rule, failed check and failure-step text.
- `failedBeforeFirstHit` gives Phase 3 a measure that pass rate can't show: a docs fix can reduce guessing even when every run already passes.
- The rules are heuristics, and they will misplace some runs. An example is a program that fails for a reason unrelated to the last file edit. Each failure step says which rule chose it and why, so a wrong one is easy to spot.
- `checks.ts` now exports `matchesHttpCheck`, used by both the check and the summary, and `docs-reads.ts` exports `docsPageOf`, so a request counts as a docs read, a hit or a failure by the same rules everywhere.

## Changes after the classifier's live test

The placement rule let a call that had already finished claim a request. The classifier's live test (ADR 0038) had an agent fetch a URL, get a 404, then write a program that requested the same URL. That later request went to the old fetch, because it named the URL and had started less than 5 seconds before the shell step. The failure step pointed at the fetch instead of `node index.js`.

Now a tool call whose result came back before the request, allowing the same 250 ms of skew, isn't considered. OpenCode records a result at the tool's end time, so the result marks when the call finished. Shell steps are recorded once, at their start, so they are always considered. If every call had finished, the latest one is still used. On the real esimadvice check none of the 225 requests moved; the fix only changes the case above.

