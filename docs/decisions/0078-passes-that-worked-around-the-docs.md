# 0078. Passes that worked around wrong docs

- Status: accepted
- Date: 2026-12-09
- Builds on: [ADR 0047](0047-shakedown-score.md) (the Shakedown Score), [ADR 0057](0057-redactor.md) (the redactor), [ADR 0076](0076-delivery-channels.md) (the GitHub Action), [ADR 0077](0077-prompts-must-not-name-what-the-docs-teach.md) (prompt leaks)

## Context

In the 9.4 proof, the Badge docs said `variant` and the library read `tone`. With prompts that give nothing away, the check still scored 100. In all 4 runs (transcripts kept by a local rerun), the agent:

1. read the docs, including the wrong page;
2. read the installed package's source in `node_modules`;
3. said they disagree, in plain words: "The docs and the installed package disagree: the docs say `Badge` takes `variant` … but the shipped `src/index.js` uses `tone`";
4. followed the code, and passed.

A pass rate can't show this. Every library that ships readable source (npm, PyPI and Go modules all do) gives agents a second source of truth inside the sandbox. A wrong docs page in exactly the kind of change docs teams make most often, a rename, scores 100.

The transcripts can show it. A scan of the 220 local runs that have transcripts:

| Signal | Runs flagged | Real contradictions |
|---|---|---|
| The agent says the docs differ ("mismatch", "incorrect", "out of date"…) | 12 | 4 |
| The agent reads installed package source | 4 | 4 |
| **Both** | 4 | 4 |

The 8 false alarms from the statement alone are failed runs guessing ("the endpoint URL may be incorrect") with no source read. The sample is small, and it has no runs on correct docs where agents read the source anyway. That negative control comes first (10.2).

## Options

| Option | Catches | Cost | Problem |
|---|---|---|---|
| **Deterministic: a source read, then a statement that the docs differ** | Runs where the agent says so | None | Misses agents that work around the docs silently |
| A model reads every passing run's transcript | Silent workarounds too | A model call per pass | Most runs pass, so it multiplies the analysis cost. Not repeatable. |
| Diff the docs against the package's exports | Renamed exports | Parsing per language | Props, fields and options aren't exports. Breaks per ecosystem. |
| Block reading package source in the sandbox | Forces the docs | None | Real developers read source. It would make the agent less realistic, and breaks installs that read their own files. |

## Decision

**Deterministic first.** A pure function, `workedAround(trajectory)`, flags a run when it has, in this order:

1. **a docs page read** (already recorded as `docs_read` events);
2. **a read of installed package source:** a shell command or file tool reading under `node_modules/<pkg>` (not `.bin`), `site-packages/`, or the Go module cache;
3. **a statement after the source read** in the agent's own messages or reasoning, that the docs and the code differ. The rule is tuned for precision on labelled runs, the way 9.1 was.

It returns the agent's sentence, the package file it read, and the docs page it read last before the source, which is the best guess at the wrong page.

**What a flag does:**
- **A finding,** category `docs_contradict_code`, on passing runs too, with the agent's quote and the page. It's the first finding a passing run can produce.
- **Less credit in the score:** a worked-around pass counts **0.5**. That's less than a pass that guessed first (0.75), because the docs actively misled. They weren't merely incomplete. This changes scores for checks that have such runs, so the changeset says so.
- **Fixes:** the fixer gets the quote and the source excerpt, so it can patch the page. The experiment measures whether the **worked-around rate** drops, since the pass rate was already 100%.
- **Shown everywhere a finding shows:** the CLI, `check.json`, the Action's comment, the dashboard.

**The Action uploads the runs.** Its artifact has no transcripts today, so neither demo PR #2 nor #5 could be explained from CI. Runs go through the redactor first (ADR 0057), as shares do.

## Consequences

- **Rename regressions in libraries get caught** when the agent notices and says so, which all 4 demo runs did.
- **Silent workarounds still pass.** A model reading passing transcripts could catch them later, at a cost. This flag's precision decides whether that's needed.
- **Scores can drop with no docs change** if a model starts saying "differs" more often. The precision measurement and the break checks guard the wording rule. The finding quotes the agent, so a person can see why.
- **More evidence in CI:** each Action run's artifact grows by the runs' transcripts, which are redacted and kept 14 days.

## As built (10.1): runs in the Action's artifact

- **How:** after a successful check, `check.sh` runs `shakedown share <checkId> --dry-run --json` with the same config. The bundle it writes (`.shakedown/shares/<checkId>.json`) is added to the `shakedown-report-<attempt>` artifact. No new redaction code: it's the share path, with its leak check (ADR 0058).
- **If redaction fails** (the share refuses when a known key survives), the step warns and the report is uploaded without runs. A missing transcript is better than a failed check, and far better than a leaked key.
- **Tests:** the share call and its config; the output path; the warning when it fails; no share call when the check failed. Breaking the call fails 3 tests. The redaction itself is already tested in `share.test.ts` ("redacts the key, emails and paths").

## As built (10.2): the detector

`workedAround({ trajectory, http, docsUrl })` in `packages/core/src/analyze/worked-around.ts`. It's pure, with no model call.

**Two changes from the plan, both found on real runs:**
- **A package archive counts as source.** One demo agent never installed into `node_modules`. It downloaded the `.tgz`, unpacked it in `/tmp` and read it. Unpacking a `.tgz` or `.whl` now counts as a source read.
- **The page comes from every docs read before the statement,** not only those before the source read. One agent read the Badge page after the source. Pages are scored by the names the agent used from its statement on (its sentence often only announces it: "differs in one important way"), plus one point when the page's path holds a name (`Badge` → `/badge.html`). Button's page also has `variant`, so without that point it tied.

**Precision:**

| Runs | Flagged | Right page |
|---|---|---|
| 4 demo runs on the wrong Badge docs (PR #5) | 4 | 4 |
| 216 earlier runs (Entur, Open-Meteo, NHL, eSIMAdvice, the in-house example, the demo) | 0 | — |
| **Negative control:** 6 runs on the correct docs (demo main, $0.03) | 0 | — |

The control showed something the plan had only guessed: **5 of its 6 agents read the package source anyway,** on docs that were right, and none of them said the docs differ. A source read alone would have flagged 5 good runs. The statement is what makes the signal precise.

**Tests:** 11, including the break checks: no source read needed (2 fail), a statement before the read counts (1), no docs read needed (1), and `node_modules/.bin` counting as source (1).

## As built (10.3): a finding and the score

- **On the run summary:** `workedAround` (quote, source file, page as a full URL, step), for passes only. A failed run is already classified, and a failure that read the source is the classifier's to explain.
- **A finding by rule:** each worked-around pass becomes a rule classification (`docs_contradict_code`, rule `worked_around`, high confidence, the quote as root cause, the page as `docsPage`) and is grouped with the failed runs' classifications. So it gets a stable id, a page target and everything findings already have: the fixer, experiments, the CLI, the comment and the dashboard. It stays out of `analysis.classifications`, which every consumer reads as "failed runs".
- **The classifier can't choose it:** its wire schema excludes the category, so a model can't label a failure with it.
- **The score:** a worked-around pass counts 0.5 and is counted in `score.workedAround`. It takes precedence over a guess (0.75): a run that did both counts 0.5, once.
- **Where it shows:** the CLI's score line ("1 worked around wrong docs (counted 1/2)") and a note under the findings; the comment's own section, "Docs that contradict the code", above "Why agents failed"; the dashboard's Overview and Findings ("runs passed by working around the docs").
- **Tests and breaks:** full credit (2 tests fail), no finding (1), the classifier allowed to choose it (1), failed runs recorded too (1), no section of its own in the comment (1).

## As built (10.4): fixes for it

- **The fix plan needed no change.** A `docs_contradict_code` finding has a page target, so it gets a docs patch like any page finding.
- **What the fixer is told:** its system prompt says such a finding's runs passed by reading the code, and asks it to make the page agree with the code. Each run shows "It passed by reading `<file>`. At R1.S12 the agent said: "…"", and, when the read printed anything, the first 1,500 characters of the source in `<source>` (new: `workedAround.sourceExcerpt`). So the fixer sees the real names, not only the agent's account of them.
- **What the experiment measures:** for this category, a run counts as a success only if it passes **and** doesn't work around the docs (it reruns `workedAround` on each experiment run). The record says so in `measure: "pass_without_workaround"`, and the CLI, the comment and the dashboard's Experiments page say "pass without working around the docs". Other findings keep `measure: "pass"`.
- **Tests and breaks:** the experiment counting workarounds as successes (1 fails), the success test ignoring workarounds (1), the fixer not told the quote (1), no source excerpt (1).

## As built (10.5): proof on the demo

Demo PR #5 (the `tone` → `variant` docs change), with its workflow pointed at `action@feat/phase-10` and 2 repeats (workflow run 48372716272, $0.13):

| | Before (Phase 9) | Phase 10 |
|---|---|---|
| Pass rate | 100% | 100% |
| Score | 100 | **50** (4 of 4 passes worked around) |
| Finding | none | `docs_contradict_code` on `/badge.html`, 4 runs |
| Fix | none | Badge page back to `tone` / `data-tone` |
| Experiment | — | 14% → 86% of runs passed without working around the docs (+71, interval +19 to +88), improved |
| Runs in the artifact | no | 18 (4 check + 14 experiment), redacted, no key |

**Two things to watch:**
- **The finding's title is whichever quote is most common,** and agents phrase it differently each run. This time it was "I found two things in the source that differ from the docs:". That's true, but it names nothing. Choosing the quote with the most code names would read better.
- **The redactor replaced 78,054 "emails" in the runs.** These are almost certainly author addresses in npm registry JSON, not the user's. The redaction is right to remove them, but it makes the bundle bigger than needed. Slimming registry traffic like model traffic is a follow-up.

**Phase 10 spend:** $0.03 (negative control) + $0.13 (this run) = $0.16. OpenRouter left: $4.75.

## Amendment (2026-12-10): the two things to watch, fixed

**The finding's title.** On demo PR #5 the four quotes tied at one run each, so the title went to the alphabetically first one, which named nothing. Two changes:
- **A quote that names no code is carried into the sentences after it,** one at a time, until one names some, if that fits in 300 characters. Three of the four demo sentences only announced a list ("…differ from the docs:"). All 8 demo quotes, from the local and CI runs, now name the code.
- **The title is the quote naming the most code,** with ties going to the most common. That's for this category only: other findings keep the most common root cause.

**The 78,054 emails.** I guessed "registry traffic is category `other`; drop those bodies". Checking a real bundle showed it backwards: the npm registry is `target` (the demo's tasks list it among their hosts), while the local docs server is `other`. Slimming `other` would have dropped every docs page body and kept the registry noise. So the share bundle drops response bodies by host, using the known registry list (`REGISTRY_HOSTS`: npm, PyPI, Go's proxy), and records `omitted.registryBodies`. On the 6-run control check the bundle went from 19.2 MB (5.3 MB gzipped) to 1.2 MB (153 KB), the email redactions from 29,304 to 0, and all 33 docs page bodies stayed.

**Breaks:** title by names for every category (1 fails), title not by names (1), no quote extension (2), extending past 300 characters (1, after making the test put a name past the limit; the first version of the test missed it), slimming by category (1), no registry slimming (1).
