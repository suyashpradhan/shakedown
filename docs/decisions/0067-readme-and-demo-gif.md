# 0067. An npm-first README, with a recorded tour of a real check's share page

- Status: accepted
- Date: 2026-12-07
- Builds on: [ADR 0057](0057-redactor.md) (the redactor), [ADR 0059](0059-dashboard-share-mode.md) (share pages), [ADR 0066](0066-starting-a-project-and-examples.md) (`init` and getting started)

## Context

The spec's Phase 6 row asks for a README with a GIF. The README so far was written for someone who clones the repository: its quick start was `pnpm install` and `pnpm shakedown`, and half of it was development commands and live tests.

What we had to work with:

- **One real result shows the whole loop.** The Entur check with two small models (gpt-4.1-nano and mistral-small-3.2): 0 of 36 runs passed, four findings, and an `AGENTS.md` fix measured at +40 points (0/10 to 4/10, 95% interval +4 to +69, on the same task, so optimistic).
- **Its saved analysis predates the score** ([ADR 0047](0047-shakedown-score.md)). Running `analyze` again would classify every run again and replace the saved classifications.
- **The GIF is public.** Real run records hold whatever the agents' requests held: 18 emails and a header value were found in this check.
- **The tools on this machine:** Playwright and its Chromium are already a dev dependency (the smoke test), and ffmpeg is installed. VHS, asciinema and agg aren't.

## Decision

The user chose:

- a dashboard tour of the real Entur check, rather than a terminal recording;
- recording with Playwright and ffmpeg, from a committed script;
- recording the redacted share copy, not the local view;
- an npm-first README, with development moved to CONTRIBUTING.

**The data.** The score was added to a copy of the check in a scratch folder, computed by `shakedownScore` from the classifications already saved; nothing was classified again, and the original files are unchanged. The share bundle was written from that copy by `shakedown share --dry-run`, run from the repository so the redactor also had the values in `.env`. It replaced 18 emails and 1 header value and found no keys.

**`scripts/record-demo.mjs <bundle.json> [--out <gif>]`:**

- starts `shakedown view --share` on the bundle, so only a redacted share page can be recorded, and stops if the page isn't one;
- drives Chromium through five stops: the Overview (score 0), the finding that agents guessed the wrong host, the run step where one did, the `AGENTS.md` fix, and the experiment's lift;
- draws a pointer, since Playwright's clicks don't, set through the DOM because the page's CSP forbids inline style attributes;
- records 1200×760 video and has ffmpeg make a 960-pixel GIF at 10 frames a second with a 64-colour palette and no dithering. The dark UI needs few colours: that took it from 6.1 MB to 3.9 MB with no visible loss.

The GIF is `docs/assets/demo.gif`, with a caption under it that gives the real numbers and how they were measured.

**The README** now has, in order: the GIF, a status line saying the package isn't on npm yet, the problem, a four-command quick start (`init`, `doctor`, `check`, `view`), how it works, what you get, what's beyond the terminal, docs links, and contributing. The command table and the live tests moved to CONTRIBUTING under "Commands". The roadmap table is gone: every phase is built, and what's left (deploying the share service) is said where it matters.

**Tests (`readme.test.ts`):** the GIF is there, is a GIF, and is under 5 MB; the README's commands go `init`, `doctor`, `check`, `view` with the scoped name; no shell block in the README, getting started or the examples index says `npx shakedown`. `docs-links.test.ts` already checks the README's links and anchors.

## Consequences

- The share banner shows the version that wrote the bundle (`shakedownVersion`), not the version that serves it, so re-recording after a release means writing the bundle again with `share --dry-run` first. The first GIF showed 0.0.0; it was re-recorded from a fresh bundle after 0.1.0 was published (2026-12-07).
- The README's quick start doesn't work until 0.1.0 is published; the status line says so and points to running from a clone.
- A dashboard change can make the GIF out of date without failing any test. The script fails if a page it clicks through has changed shape, so re-recording finds that.
- The recording isn't run in CI: it needs ffmpeg and real check data, which isn't in the repository.

## Alternatives considered

- **A terminal recording of `check`** with the live board. It shows the product working, but a real run costs money and minutes, and the Open-Meteo example passes everything, so it would show no findings or fixes. The dashboard tour shows the whole loop.
- **VHS, asciinema or a screen recorder.** VHS and asciinema only record terminals and would be new tools to install; a hand recording can't be repeated after a UI change.
- **Recording the local view.** It shows local paths, command hints and unredacted run data.
- **Running `analyze` again for a real score.** It would cost money and overwrite the saved classifications, which other records refer to.
- **Committing the share bundle** so anyone can re-record. It's 4 MB of real (redacted) run data; the GIF shows only a few pages of it.
