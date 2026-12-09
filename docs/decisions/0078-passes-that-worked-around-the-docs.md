# 0078. Passes that worked around wrong docs

- Status: proposed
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
