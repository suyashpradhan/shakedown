# 0040. `shakedown analyze`: a check's failures, analysed and saved

- Status: accepted
- Date: 2026-12-04

## Context

Steps 3.3 to 3.5 built the parts: a summary of each run (ADR 0037), a classifier for each failed run (ADR 0038) and findings grouped by fix target (ADR 0039). Nothing ran them on real runs or saved what they found. The fixer (`shakedown fix [findingId]`) needs saved findings to work from, and the report needs them to show.

The spec plans `shakedown analyze [runId]`, "findings for completed runs", and has `check` run generate → run → analyze → fix → verify, ending with the "top 3 findings".

Two things decide what analysis covers:
- **Findings need a set of runs.** A finding counts failed runs out of all of a task's runs, and groups runs from several tasks that point at one docs page. One run alone can't make a finding worth fixing.
- **The classifier needs context a single run doesn't have**: the task's prompt and the docs it was written from. A check records both: its tasks folder, and the generation (with `pages.json` and each task's `whyDocsNeeded`). Runs started by `shakedown run` have the task but no page map.

## Decision

**Analyse a check, not a run.** `shakedown analyze [checkId]` takes a check id, as named under `.shakedown/checks/`, and defaults to the newest. This differs from the spec's `[runId]` on purpose: the check is the unit that has the runs, the task folders and the docs together.

**What it does** (`analyzeCheck` in `core/src/analyze/analysis.ts`):
1. Reads the generation's `pages.json` and `generation.json`. Without a page map the classifier still runs, without the docs, and `docsShown: false` says so.
2. For each run in `check.json`: loads the task, the run's meta, verdict, trajectory and HTTP records, and summarises it.
3. Classifies failed and incomplete runs, four at a time (`ANALYSIS_CONCURRENCY`), each with the task's prompt, its `whyDocsNeeded` and the page map.
4. Groups the classifications into findings, with each task's run count taken from the summaries.
5. Saves `analysis.json` beside `check.json`: `classifierModel`, `docsShown`, `costUsd`, every summary, every classification, the findings and the runs it couldn't read (`CheckAnalysisSchema`).

**A run it can't read is listed, not fatal.** A missing or broken file in one run goes into `unreadable` with the reason; the other runs are still analysed. Only an internal error (a bug) stops the analysis.

**Analysing again replaces `analysis.json`.** One check has one current analysis. The model's answers are cached, so running it again with the same model costs nothing; a new model or a bigger budget gives a new analysis.

**Without `OPENROUTER_API_KEY`, only the rules run.** The command still works and says so; failures no rule explains are listed as not classified. `classifierModel` is `null`, so the file doesn't claim a model that wasn't used.

**`check` analyses at its end**, unless `--no-analyze`:
- The classifier gets a tenth (`ANALYSIS_BUDGET_SHARE`) of what's left after writing tasks, taken from the agents' share, the way the judge's quarter is.
- It runs only if some agent ran. With no runs there is nothing to explain, and the share would be spent on nothing. Since agents only run when money is left, the classifier's share is never empty at this point, so there is no separate "rules only" path inside `check`.
- `check.json` is written first, then written again with `costUsd.analysis` and the new total. If the analysis fails, the check's own record is already saved.
- It prints the top 3 findings, as the spec's summary asks; `shakedown analyze` prints them all.

## Alternatives considered

- **`analyze [runId]`, as in the spec.** One run gives a classification, not a finding: no count across repeats, no grouping across tasks. A list of run ids would work, but then each caller has to find the task and the docs for each run, which the check already knows.
- **Save per run** (`runs/<id>/classification.json`). It suits runs outside checks. But findings are per check, and the same run analysed by two models would need two files or an overwrite. One file per check keeps summaries, classifications and findings consistent with each other.
- **Keep analysis out of `check`.** `check` is the command most people will run; ending it without saying why runs failed leaves out the point of the tool. `--no-analyze` keeps the old behaviour for anyone who wants it.
- **Give the classifier its own budget in `check`** (a `--classifier-budget` flag). One `--budget` for the whole check is easier to reason about, and a tenth is enough: if writing tasks costs $0.60 of $5, the share is $0.44, about 65 failed runs at the measured $0.0067 a classification (ADR 0038). That figure is from a short test prompt; full-size docs will cost more per call.
- **Classify one run at a time.** Simpler, but a check with 20 failures would wait for 20 model calls in a row. Four at a time is a guess at a safe level, not a measured limit; the gateway's retries cover an occasional rate-limit answer.

## Consequences

- On the real esimadvice check, `analyze` reads all 12 runs, finds 4 failures, explains all 4 by rule for $0, and saves 2 findings. The model path hasn't been tested on a real check yet; that needs a check whose failures the rules don't explain.
- Runs from `shakedown run` can't be analysed. If the fixer needs them, a later step can wrap them in a check-like record.
- `analysis.json` grows with the check: every summary is saved, including those of passing runs, so the dashboard can show runs without rebuilding summaries.
- Re-analysing overwrites the previous result. Keeping history is left to git or to copying the file.
- A check's spend now splits four ways (tasks, agents, judge, analysis), and `check.json` reports each.
