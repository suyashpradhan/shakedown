# 0039. Findings: failures grouped by where their fix goes

- Status: accepted
- Date: 2026-12-04

## Context

The spec asks the analyzer to "cluster similar failures". What a cluster is for comes from the steps after it:
- **`shakedown fix [findingId]`** writes fixes per finding;
- **an experiment** re-runs a fix's "affected tasks" and measures lift;
- **the summary** shows the "top 3 findings with one-line fixes";
- **the dashboard** groups findings "by root cause category", "each with evidence steps linking into run detail; affected tasks".

So a finding drives one fix and one experiment. If two different problems share a finding, one fix has to address both. If one problem is split across findings, it gets fixed and tested twice.

Each failed run arrives classified (ADR 0038): a category, a one-sentence root cause, the docs page where the cause lies (when the classifier named one), the failure step and evidence. Root-cause sentences from the model differ in wording even when they describe the same problem, so the text can't be the grouping key.

## Decision

**Group in code, by category and fix target.** `clusterFindings(classifications, { runsPerTask })` in `core/src/analyze/findings.ts` returns findings and the runs it couldn't use. No model is called.

| Category | Grouped by | Fix target |
|---|---|---|
| `task_defect` | The task, whatever page the run mentions | `task`: fix or drop the task, not the docs |
| `environment` | The rule that found it (`sandbox_error`, `host_unreachable`), or `model` when the classifier chose it | `setup`: Shakedown's sandbox or network |
| Every other category, with a docs page | Category + the page, matched as in the classifier (host and path, ignoring a trailing slash, `.md`/`.mdx` and `/index`) | `docs_page`, with the URL most of its runs named |
| Every other category, no page | Category + task | `unlocated`: the fixer has to find where |

Different categories on one page stay apart: a missing endpoint (`docs_gap`) and a wrong example (`stale_example`) need different fixes. A finding spans tasks when their runs point at the same page, because one docs fix should help all of them, and the experiment re-runs all of them.

**What a finding holds** (`FindingSchema`, `schemas/src/analysis.ts`):
- an **id** made from the category and a hash of the grouping key, such as `docs-gap-3f2a1c9e`. It is the same for the same problem in a later check, so a finding can be followed over time;
- the **target**;
- a **title**: its most common root cause;
- **every distinct root cause** with the runs that gave it;
- **each run**, with its failure step, evidence labels, confidence and source, so the report can link into the run at the right step;
- the **affected tasks**, with failed runs out of all the task's runs when the caller passes `runsPerTask`;
- **confidence counts** and the classification cost.

**Order:** most runs first, then most tasks, then category order (docs categories first), then id. Ties in root causes break alphabetically. The output is the same whatever order the runs arrive in.

Runs the classifier skipped (a failed call, a spent budget) are returned as `unclassified`, never as a finding, so the report can say how much went unexplained.

Low-confidence classifications are included and counted. Hiding them would drop failures from the report; the counts let a reader see how sure each finding is.

Nothing is saved yet. `shakedown analyze` (3.6) saves summaries, classifications and findings.

## Alternatives considered

- **Code groups, then a model merges groups** that describe the same problem under different pages, and writes titles. It would catch a cause the classifier filed under two pages, such as `llms.txt` and the page it links to. But it costs about a cent per check, isn't repeatable from call to call, and needs its own checks. Since its groups decide which fixes get written and tested, a wrong merge is expensive. It can be added later on top of these groups if real checks show split findings.
- **A model clusters everything** from the root-cause sentences. It is the most flexible and the least predictable, for the same reasons.
- **Group by root-cause text** (exact, or with embeddings). Exact text never matches across model calls. Embeddings need a new dependency or another model call, and similar wording isn't the same as the same fix.
- **Group by task.** It's simple, but one docs gap that breaks three tasks would become three findings and three fixes for one page.

## Consequences

- On the real esimadvice check, the 4 failures become 2 findings, one per broken task: 3 of 3 runs of `esim-price-index-top3-per-gb`, and 1 of 3 of `esim-dataset-headline-stats`. Both target the task, which matches the fix a person would make: drop `noHttpErrorsFrom` from both.
- Findings are only as good as the classifier's `docsPage`. If it names different pages for the same gap, the gap is split across findings. The page names are normalised, but two genuinely different pages stay apart.
- Two different gaps on one page in one category share a finding. Each keeps its own root cause and runs in the finding, so the fixer sees both.
- Findings are only ranked by size. Which to fix first, and how much each one counts, is for the Shakedown Score and the fixer.
