# 0054. The Compare page and keyboard navigation

- Status: accepted
- Date: 2026-12-06
- Builds on: [ADR 0051](0051-dashboard-shell.md) (dashboard shell), [ADR 0053](0053-findings-fixes-experiments-pages.md) (Findings, Fixes, Experiments)

## Context

The spec's last dashboard page is **Compare**: "Two sessions side by side (e.g. before and after a docs change, or two models)". It also asks for keyboard navigation: `j/k`, `/` search, `?` shortcuts.

Two checks are rarely like for like. Tasks are generated per check, so a later check of the same site may have reworded a task, changed its checks, or added one. A pass rate over different tasks moves for reasons that have nothing to do with the docs.

## Decision

### Compare: `/compare?a=<checkId>&b=<checkId>`

A page of its own, reached from the header, with a picker for A and B and a Swap link. Without both ids in the address, it opens on a default pair:
- B is the newest check that can be read;
- A is the check of the same site before it, or else the next newest.

With fewer than two readable checks, it says how to get another.

The page shows:
- **At a glance:** the Shakedown Score, pass rate, runs, docs pages read per run, passes without docs, cost and time, as A, B and B minus A;
- **By model:** each model of either check, "not run" where a check didn't use it;
- **By task:** only tasks both checks ran word for word, then the ones that changed, and those in one check only;
- **Failed runs by cause:** failed runs per finding category, once both checks are analysed.

A change the wrong way is red: a lower score or pass rate, or more failed runs for a cause. Runs, cost and time have no better direction and stay grey.

Above the tables, plain notes say what makes the comparison less than like for like: different sites, models, repeats, judge, and how many tasks are the same.

### Tasks line up by id and content

A task matches only when both checks have the same id, the same prompt and the same manifest. Manifests are compared as JSON with object keys sorted, so key order can't make equal tasks differ. A task whose files couldn't be read in either check can't be shown to be the same, so it counts as changed.

A changed task is listed with both pass rates, under "Same id, but the prompt, checks or limits changed: not compared", and never gets a change column.

### The keyboard

`keyAction` in `model/keys.ts` is a pure function from a key press to an action, so the mapping is tested without a browser:

| Key | Does |
|---|---|
| `j` / `k` | Next / previous item |
| `Enter` | Open the selected item's main link |
| `/` | Focus the page's filter |
| `1`–`5` | Overview, Tasks, Findings, Fixes, Experiments |
| `?` | Show or hide the shortcuts |
| `Esc` | Close the shortcuts; in the filter, clear it |

Keys typed into a field, keys with Ctrl, Cmd or Alt (the browser's own), and Enter on a link or button are left alone.

Pages stay props only. They mark their items `data-nav` (with `tabIndex={-1}`), each item's main link `data-nav-open`, and their filter box `data-filter`. One `Keyboard` component in the app's root finds them in the page.

Enter follows only a marked link, never just the item's first link: on a task card the first link is a docs page, which opens a new tab. The main links are:

| Page | Item | Enter opens |
|---|---|---|
| Overview | a task row | its card on Tasks |
| Tasks | a task card | its first run |
| Findings | a finding | its first run, at the failure step |
| Fixes | a fix | its experiment |
| Experiments | an experiment | its fix |
| Run detail | a step | nothing |

### Filters, per page

`/` filters this page's list, as the spec's "search" asks, rather than searching across checks. It covers Tasks, Findings and Fixes, when there's more than one, and a run's steps. Every word typed must appear, in any case. What each item is searched by is in `model/filter.ts`:
- **a task:** its title, id, prompt and checks;
- **a finding:** its title, id, category, tasks, runs and root causes;
- **a fix:** its summary, rationale and finding;
- **a step:** what it said, ran, called or got back.

## Alternatives considered

- **Compare all tasks by id.** Simpler, but a reworded task would show a lift or a drop that the docs didn't cause.
- **Compare inside a check's tabs.** Compare is about two checks, so it doesn't belong to either.
- **A search across every check.** Useful later, but it needs an index, and filtering the page in front of you is what the shortcut is for.
- **Each page handling its own keys.** Five copies of the same listener, and pages that are no longer props only.
- **A keyboard library.** The keys are seven, and the rules that matter (fields, modifiers, links) fit in one tested function.

## Consequences

- The listener, the focus moves and the overlay only run in a browser. The HTML tests check the markup they rely on, and the Playwright test (4.8) should press the keys.
- A filter that hides the failure step also hides its highlight; clearing the filter brings it back.
- The checks of one site are compared at face value. Pages fetched at different times may differ, and Compare doesn't know.
