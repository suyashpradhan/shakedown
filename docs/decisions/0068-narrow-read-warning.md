# 0068. Say when a check read only one or two pages, and where to start instead

- Status: accepted
- Date: 2026-12-07
- Builds on: [ADR 0029](0029-docs-reader.md) (the docs reader's scope), [ADR 0034](0034-check-command.md) (`check`, counting docs reads), [ADR 0036](0036-llms-txt-and-openapi-pages.md) (`llms.txt` and OpenAPI pages)

## Context

The first checks of the published 0.1.0 package ran from npm, in an empty folder, the way a new user would. Two things showed up.

**A start URL that is one page reads that page alone.** The Entur check was started from `https://developer.entur.org/pages-journeyplanner-journeyplanner/`. Every docs page on that site is a sibling (`/pages-journeyplanner-quickstart`, `/pages-journeyplanner-nearest…`), not a child. The reader reads only pages at or under the start path (ADR 0029), so it read 1 page, and the tasks were written from that page alone. The counter uses the same rule (ADR 0034), so when two agents read `/pages-journeyplanner-nearest…` and another docs page, their runs still showed "0.0 docs pages". Nothing in the output said why. Getting started says to use the docs root, but pasting the page you care about is what people do.

**Small wording problems** in the same output:

- `doctor` printed "Ready: all checks passed." right under a `!` warning;
- "Read 1 pages";
- each task title printed twice: in the "Writing 6 tasks: …" line, then again as it was written;
- "Analyzing failures · classifier up to $0.07" when no run had failed.

## Decision

The user chose to **keep the scope rule and say when it bit**:

- `narrowRead(startUrl, pagesRead)` in core: a read is narrow when the start URL is below the site root and fewer than `NARROW_READ_PAGES` (3) pages were read. It returns the scope (`/pages-journeyplanner-journeyplanner/`) and the start URL's parent folder (`https://developer.entur.org/`).
- **The crawl line says it at once,** so a user can stop before paying for tasks: `Only pages under /pages-journeyplanner-journeyplanner/ are read. To read more of the docs, start from https://developer.entur.org/`.
- **The check summary says it again**, next to the docs-read numbers it affects: `The tasks were written from 1 docs page, and only pages under … count as docs read. To check more of the docs: shakedown check https://developer.entur.org/`.

And the wording:

- `doctor` with warnings and no failures ends `Ready, with 1 warning above: nothing to fix first.`
- `plural()` in the CLI's `format.ts`: "1 page", "2 pages".
- The plan line is `Writing 6 tasks`; each title appears once, as it is written or dropped.
- The `analyzing` event carries `failedRuns`. The CLI prints `Analyzing 2 failed runs · …` and nothing when none failed. The analysis still runs then, because the score comes from it; it calls no model.

## Alternatives considered

- **Count the docs' own links.** Count a page the docs link to on the same host as a docs read, even outside the start path. That would be more accurate from a narrow URL, but the generation record would have to keep the links it left out, and the reader would still have written tasks from one page.
- **Count any page on the docs host.** Simplest, but ADR 0034 rejected it: pricing, blog and landing pages would count as reading docs.
- **Widen the scope to the start URL's parent folder.** That fixes Entur, but `open-meteo.com/en/docs` would widen to `/en/`, which is the marketing site. Saying so and letting the user choose keeps the rule predictable.
- **Warn based on out-of-scope links the reader saw.** That's a better signal than a page count, but it needs the reader to record what it skipped for scope. A count under 3 is cheap, and it catches the case we met.

## Consequences

- A check started from one page still reads one page and undercounts docs reads, but now it says so twice, with the URL to use instead.
- The threshold is a guess. A narrow start URL that happens to have 3 or more child pages gets no warning, even if its siblings are the real docs.
- The `analyzing` event gained a field. Code that builds these events (tests, anything replaying them) must add it. Code that only reads them is unaffected.
- **What these checks also showed:** neither check exercised failure analysis, fixes or experiments. Open-Meteo: every agent went straight to the right API and read no docs. Entur: 18 of 18 passed with Claude Haiku 5.5, mostly without docs. The Dec 4 Entur check that scored 0 used gpt-4.1-nano and mistral-small-3.2 (ADR 0067). Well-known APIs and a capable model pass without the docs. The summary's "passes read no docs" line already says this.
