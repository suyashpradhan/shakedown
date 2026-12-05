# 0042. Experiments: a fix's lift, measured across repeats

- Status: accepted
- Date: 2026-12-04

## Context

A fix (ADR 0041) is a proposal. The spec asks Shakedown to prove it: "Apply a fix (via proxy rewrite or injected file), re-run affected tasks with repeats, compute lift and confidence". It also sets the bar for claiming anything: "experiments report lift only when the difference holds across repeats", and "metrics from code, judgment from LLMs". Phase 3 is done when the report shows "findings, fixes, measured lift on at least one real target".

Three facts shape the design:

1. **A docs patch is a set of edits to the page's markdown as Shakedown read it** (`pages.json`). For an HTML page, that markdown is the main content converted. Agents in the check fetched the live HTML.
2. **Agent runs are noisy.** On the esimadvice check, one task passed 2 of 3 runs with the same model, prompt and docs: identical runs disagree. Five runs per side can tell a big effect from luck, and not a small one.
3. **The fixer saw the finding's tasks.** A fix measured on those tasks is measured on its own training data.

Before building, these choices were put to you: the baseline, which tasks, repeats and the reliability rule, and whether `check` verifies by default. You chose the recommended option each time.

## Decision

**Two arms, run together and interleaved.** An experiment re-runs the finding's tasks in a baseline arm and a fix arm. `planRuns` takes the arms and nests them innermost (task → model → repeat → arm), so baseline and fix runs alternate in one `runAll` call. A change over the experiment's few minutes (the API, the model provider's load) affects both arms alike. Each run's `meta.json` carries `experiment: {id, fixId, arm}`, and its id carries `-baseline-` or `-fix-`.

**What each arm sees:**

| Fix | Baseline arm | Fix arm |
|---|---|---|
| Docs patch | The proxy serves the page's markdown as Shakedown read it | The proxy serves the page with the edits applied |
| `AGENTS.md` | The task's workspace as it is | The same, plus `AGENTS.md` at the top (it replaces a task file of that name) |
| Error message | Not run: `not_verifiable`. The message lives in the product, so re-running agents can't change it | |

**The proxy serves pages itself** (`serve` in `ProxyConfigSchema`; `_serve` in `shakedown_proxy.py`):
- A GET to a listed host and path gets the page with status 200 and `text/markdown`. Nothing is sent upstream, so no key is swapped in.
- Paths match without the query or fragment, with escapes undone and a trailing slash ignored. The TypeScript side (`servedPath`) and the Python side (`_route`) do the same and must change together.
- The exchange is recorded with `served.label` (the arm), and allowlist refusals still apply.
- Only the patched page is served. Every other page stays live.

**Both arms get markdown** (your choice). Serving the patched markdown against the live HTML would change two things at once, the content and the format. A lift could then come from the format alone, for example because markdown is shorter and easier for a model to read. Serving both arms from the snapshot also pins the page: if the live page changes during or after the check, both arms still see the version the fix was written for. Before running, code checks that the page is still in the page map with the fix's `pageHash`, and that the edits still apply. Otherwise the fix is `skipped` with the reason.

**Tasks: the finding's own** (your choice). The record says `sameTasks: true`, and every report says the tasks were the fixer's own, so the lift is optimistic for other tasks.

**Repeats: 5 per task, model and arm** (your choice; `--repeats` changes it). The judge is off in experiments: verdicts come from the task's checks only, the same rule in both arms. The judge would add cost and its own run-to-run variation, and the lift compares arms, not the judge's opinion.

**Lift, computed in code** (`experiment/stats.ts`):
- Each arm's pass rate is over its counted runs: pass, fail and incomplete. Infrastructure errors are left out, as in `check`.
- Lift is the fix arm's rate minus the baseline's, with a 95% interval by Newcombe's hybrid score method (method 10 in Newcombe, 1998), built from each arm's Wilson interval. The tests check it against the paper's published values.
- `improved` when the whole interval is above 0, `worse` when it's below, otherwise `inconclusive`. `reliable` is true unless inconclusive. This is your choice of the interval rule.

What 5 runs a side can show, for one task:

| Baseline → fix | Lift | Outcome |
|---|---|---|
| 0/5 → 3/5 | +60 | improved |
| 1/5 → 3/5 | +40 | inconclusive |
| 1/5 → 4/5 | +60 | inconclusive (the interval starts at −0.0003) |
| 2/5 → 5/5 | +60 | improved |

Runs are pooled across the finding's tasks. Every task gets the same number of runs in each arm, so pooling compares like with like. Treating pooled runs as one binomial sample overstates the variance when tasks differ in difficulty, so the interval is, if anything, too wide.

**Reached: did the runs meet the fix?** For each arm, the record counts runs that met that arm's version:
- for a docs patch, runs that fetched the served page (the proxy's `served` label);
- for an `AGENTS.md`, fix-arm runs whose model request contained a line of it (the longest line, JSON-escaped).

It's reported, not used to filter. Comparing only the runs that read the page would compare agents that chose to read the docs with agents that didn't, which is a selection effect, not the fix. Like intention-to-treat in a trial, every run counts, and "reached" says how much of the arm the fix could have touched.

**`shakedown verify [fixId]`** verifies one proposed fix or all of them:
- for `--check <id>` or the newest check;
- with the check's models;
- within `--budget` (default $1): each experiment gets an equal share of what's left, so the first can't starve the rest;
- it needs the model key and Docker.

Results go to `experiments.json` beside `fixes.json`, one record per fix: `measured`, `not_verifiable` or `skipped`. Verifying a fix again replaces only its record.

**`check` verifies by default** (your choice), unless `--no-verify`, `--no-fix` or `--no-analyze`:
- the experiments get a quarter of what's left after writing tasks, taken from the agents' share;
- they cover the top 3 proposed fixes;
- each fix's lift prints under it;
- `check.json` gets `costUsd.verify`.

No new dependencies: the statistics are about 40 lines.

## Alternatives considered

- **Reuse the check's runs as the baseline.** That halves the cost, but the check's agents fetched live HTML at another time. A format change or a page edited since would be counted as the fix's lift.
- **Patch the live HTML.** The fixer's edits apply to the markdown it saw. Mapping them back into arbitrary HTML is unreliable, and the result couldn't be checked.
- **Run the arms one after the other.** It's simpler, but anything that drifts in between (the API, the provider, the time of day) lands on one arm only.
- **Fisher's exact test.** It's stricter at this size (2/5 → 5/5 isn't significant), and it gives a p-value, not an interval to show as an error bar.
- **A bootstrap interval.** With 5 runs a side there are too few distinct resamples for it to mean much. Wilson-based intervals are built for small samples.
- **Held-out tasks** (other tasks that read the patched page). They'd measure whether the fix helps beyond what the fixer saw, at 2–3× the cost. They're deferred, and the optimism is labelled instead.
- **Count only runs that reached the fix.** That's the selection effect described above.

## Consequences

- An experiment's baseline isn't the check's pass rate: it sees markdown, at another time. Compare the two arms, not an arm with the check.
- An agent can find the same content at a URL that isn't served, such as a `.md` variant, `llms-full.txt` or another page, and get the live, unpatched text. That works against the fix (the estimate errs low), and "reached" shows how often the served page was fetched.
- Two things are unverified with real OpenCode: that it reads `AGENTS.md` from `/workspace`, and that the text lands within the first 64 KB of the recorded model request, where "reached" looks. If either fails, an `AGENTS.md` fix shows 0 reached and a lift near 0. The first real experiment must check this.
- Cost: an experiment is 10 runs per task (5 a side). On the esimadvice check a Haiku run cost about $0.0055, so roughly $0.06 per task per fix.
- Same-task lift is optimistic. The interval covers the noise in the runs, not the fact that the fixer saw these tasks.
- Nothing has been measured on a real target yet. The offline Docker tests prove the mechanics: served pages, injected files, tags, tallies. Only a real check with a docs finding will show a real lift.

## Amendment (2026-12-05, branch review)

A fix's id is its finding's id plus its kind, so `shakedown fix` writing a fix again keeps the id. `experiments.json` then attached the earlier version's lift to the new text, and `analyze` and `check` printed it under the new fix. Each experiment record now has `fixHash`, a hash of the change it ran (`fixHash` in `core/src/experiment/verify.ts`). A lift is shown only under the same change (`experimentFor`), and the next `verify` drops records for earlier versions. Records saved before `fixHash` existed still match on id.
