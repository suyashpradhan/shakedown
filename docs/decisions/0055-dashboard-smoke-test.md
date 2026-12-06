# 0055. A Playwright smoke test for the dashboard

- Status: accepted
- Date: 2026-12-06
- Builds on: [ADR 0051](0051-dashboard-shell.md) (page tests render to HTML), [ADR 0053](0053-findings-fixes-experiments-pages.md) (`useFragment`, copy buttons), [ADR 0054](0054-compare-and-keyboard.md) (keyboard), [ADR 0010](0010-continuous-integration.md) (CI)

## Context

The dashboard's pages are tested by rendering them to HTML in Node (ADR 0051). That checks what a page shows for given data. It can't check anything that needs a browser:
- the real server (`shakedown view`) serving the built files, its CSP, and `index.html` for deep links;
- `useFragment`, which makes a link to a step on another page scroll there and set `:target`;
- the copy buttons;
- the keyboard: focus moves, the filter, Enter, the `?` overlay, the tab digits.

In 4.6 and 4.7 these were checked by hand in the in-app browser, and that is where both real bugs of those steps were found: links to `#S5` that didn't land, and Enter opening a docs page in a new tab. A check that only happens by hand happens once.

## Decision

### Playwright, Chromium only

`@playwright/test` 1.65.2 is a root dev dependency, with Chromium only. The test checks our code (routing, focus, clipboard calls, fragments), not differences between browsers, so one browser is enough. Firefox and WebKit would triple the download and CI time for little more.

### The real server on a made-up output folder

`packages/dashboard/playwright.config.ts` writes an output folder into a fixed temp folder (`shakedown-e2e/.shakedown`), then starts the built CLI, `shakedown view --no-open --port 4810`, in it. The folder is the dashboard's own test fixtures (`src/testing/fixtures.ts`), written as the files `shakedown check` saves:
- two checks of one site;
- tasks, an analysis, fixes and experiments;
- one run.

Core's real readers parse them, so the files can't drift from the schemas without the test failing.

Mocking the API (`page.route`) would skip the server, its CSP and its fallback. Committing a real check would put agent transcripts in the repository.

### What it checks

Six tests, in `packages/dashboard/e2e/dashboard.spec.ts`:
- `/` opens on the newest check, and a deep link (`/checks/<id>/findings`) loads;
- "run-6 at S5" on Findings lands on step 5, scrolled into view and `:target`, and Back returns;
- Copy patch and Copy as GitHub issue write the right text, and the button says "Copied";
- the keys on Tasks: `j`/`k` move focus; `/` focuses the filter; text typed there (including a `j`) filters rather than navigates; Esc clears it and gives the keys back; Enter opens the first run;
- `?` opens the shortcuts and takes focus; other keys do nothing while it's open; Esc closes it; `1`–`5` switch tabs;
- Compare opens on the default pair, and Swap flips it.

On every test, any page error or console error fails it, and that includes CSP violations.

The real clipboard is never touched: an init script replaces `navigator.clipboard.writeText` with a recorder.

### When it runs

`pnpm test:e2e` builds, then runs it. `pnpm test` stays browser-free. CI installs Chromium and runs the smoke test after `pnpm test`, on both Node versions.

## Alternatives considered

- **Testing Library with happy-dom in Vitest.** Clicks in Node, but no real focus, layout, `:target`, CSP or server, and two more dependencies (ADR 0051).
- **Three browsers.** See above.
- **Inside `pnpm test`.** One command, but every local test run would need the browser installed, and get slower.
- **Local only.** Free, but a regression shows only when someone remembers to run it.

## Consequences

- Each machine and CI job downloads Chromium (`pnpm exec playwright install chromium`, about 150 MB) once per Playwright version.
- The smoke test depends on the build: `pnpm test:e2e` builds first, and CI runs it after the build step.
- `view` reads `index.html` once at start, so the test always starts its own server (`reuseExistingServer: false`).
- In Chromium, Esc in a search box clears it natively, so the test checks that focus leaves the box (which is ours), not only that it's empty.
- Traces of failed tests are kept in `test-results/` (ignored by git). CI doesn't upload them yet.
