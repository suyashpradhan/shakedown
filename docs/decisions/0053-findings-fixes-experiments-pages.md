# 0053. The Findings, Fixes and Experiments pages

- Status: accepted
- Date: 2026-12-06
- Builds on: [ADR 0039](0039-findings-by-fix-target.md) (findings), [ADR 0041](0041-fixer.md) (fixes), [ADR 0042](0042-experiments.md) (experiments), [ADR 0052](0052-run-detail-page.md) (Run detail)

## Context

The spec lists three pages after Run detail:
- **Findings,** "grouped by root cause category; each with evidence steps linking into run detail; affected tasks".
- **Fixes,** with the "patch diff (before/after), target page URL, rationale, copy-patch and copy-as-GitHub-issue buttons".
- **Experiments,** with the "before vs after pass rate with repeats, per task, lift and whether it's reliable".

The data is in the bundle already: `analysis.findings`, `fixes`, `experiments`. One question needs the server: a fix written again keeps its id, so an experiment can be about an earlier version of it. The CLI tells by hashing the fix's change (`fixHash`, SHA-256 of canonical JSON, Node's `crypto`) and comparing it with the experiment's `fixHash`.

## Decision

### Three tabs, cross-linked

Findings, Fixes and Experiments are tabs beside Overview and Tasks, as the spec lists them:
- each finding links to its fix;
- each fix links to its finding and its experiment;
- each experiment links to its fix and to every run on both sides.

Each card has an anchor: a finding's id, a fix's id, or for a fix that wasn't written, its finding's id. Experiments are anchored by fix id.

### The server decides which experiments are outdated

`ReportBundle` gains `outdatedExperiments`: the ids of fixes whose experiment isn't about the fix now in `fixes.json`. `readReport` computes it with the CLI's own `experimentFor`:
- an experiment whose `fixHash` differs from the current fix's is outdated;
- so is one whose fix is gone from `fixes.json`;
- one saved before `fixHash` existed is taken at its word, as the CLI does.

The dashboard never recomputes the hash. A share page gets the answer inside the uploaded bundle.

An outdated experiment still shows, under a red warning with the `verify` command to measure the fix as it is. The Fixes page and the copied issue never quote its lift.

### Findings

Findings keep the analysis's ranking, grouped by category in the order each category's first finding ranks. Task defects and sandbox trouble (`task_defect`, `environment`) come last, under "Not about the docs": they're left out of the score and never fixed in the docs (ADR 0038).

Each finding shows:
- where its fix goes (the docs page as a link, when it's a web address);
- its tasks, with failed out of total runs;
- each root cause, with how many runs gave it;
- each run, linked at its failure step (`/runs/<runId>#S21`), with its evidence;
- its fix, or the `shakedown fix <findingId>` command when none was written.

In a run's evidence, `S` and `H` labels link into the run; `P` labels (docs pages the classifier saw) stay text.

### Fixes

Each proposed fix shows:
- what it changes: the page, an `AGENTS.md`, or the API's answer to a request;
- whether it was measured, and how;
- the model that wrote it, and the cost;
- the rationale and evidence;
- the change itself: a docs patch as a coloured diff, an `AGENTS.md` as text, an error message as "now" and "proposed" side by side.

Rejected, skipped and not-fixable records say why.

The fixer cites `R1.S21`: step 21 of the first run it was shown, which is the finding's first run (`fix/fixer.ts`). These link to that run's step. `P`, `T` and `REF` stay text. If the check is re-analysed after the fix was written, the finding's runs may be in a different order. The labels would then point at different runs, so a fix older than its analysis should be written again.

**Copy patch** copies what you'd apply: the diff, the `AGENTS.md` text, or the proposed message.

**Copy as GitHub issue** copies markdown: the fix's summary as the title line, then where it was found, what agents got wrong (category, finding, failed runs per task), the change, the rationale, and what was measured. The lift appears only when the experiment is current, and always with "measured on the tasks the fix was written from, so it's an optimistic estimate". Code fences are one backtick longer than any run of backticks in the text, so an `AGENTS.md` with its own code blocks can't close the fence early.

Nothing is sent anywhere: the text goes on the clipboard, to paste into any tracker. `navigator.clipboard` needs a secure context. `127.0.0.1` is one, and so is an https share page. If the write fails, the button says "Couldn't copy".

### Experiments

Each measured experiment shows:
- its outcome: "Improved: the lift holds", "Worse: the fix hurt" in red, or "Inconclusive: could be chance";
- both sides' passes out of counted runs, with bars;
- the lift with its 95% interval, and the optimistic-estimate caveat;
- a row per task;
- how many runs met the fix ("fetched the patched page", "were sent the AGENTS.md");
- the models, repeats, cost, time and any early stop;
- the runs on both sides, each linked to its Run detail page.

### Jumping to a step on another page

A link to `/runs/<runId>#S21` didn't land. The router scrolls when it navigates, but the run's data arrives afterwards, so step 21 didn't exist yet. A route change also doesn't update CSS `:target`, so the highlight never showed. That also affected 4.4's Overview-to-task links.

`useFragment` waits until the page's data has rendered. If the address has a fragment whose element isn't the `:target` yet, it calls `location.replace('#S21')`. That is a real fragment navigation: it scrolls, sets `:target`, and adds no history entry, so one Back returns to the page you came from.

## Alternatives considered

- **Hashing in the browser.** `crypto.subtle` can do SHA-256, but asynchronously, and canonical JSON would need a second copy that must match core's byte for byte.
- **Not marking outdated experiments.** The page would claim a lift for a fix that was never measured.
- **One Findings page holding each fix and experiment.** Fewer pages, but very long cards, and the spec's Fixes and Experiments pages would be gone.
- **Opening a new GitHub issue page with the text in the URL.** It needs the repository's address, sends the text to GitHub on click, and long patches overflow URL limits.
- **Scrolling by hand with `scrollIntoView`.** It scrolls, but doesn't set `:target`, so the highlight would need state of its own.

## Consequences

- `ReportBundleSchema` has one more required field. No bundle has been published yet, so nothing old needs reading.
- `useFragment` and the copy buttons run only in a browser. The HTML-rendering tests check the markup; the Playwright test (4.8) should click a copy button and follow a `#S` link.
- The real Entur fixes contain sandbox remarks from before ADR 0045 ("The sandbox may block other sites"). The page shows them as written; writing the fixes again would clear them.
