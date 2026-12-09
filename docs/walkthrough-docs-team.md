# Walkthrough: a component library's docs team

What the [GitHub Action](github-action.md) looks like from a docs team's side, on a real repository: [suyashpradhan/shakedown-demo-docs](https://github.com/suyashpradhan/shakedown-demo-docs). Every number here is from a real run (December 2026, agents on `anthropic/claude-haiku-5.5`, one run per task).

## The setup

The repository is a small React component library (`Button`, `Badge`, `createTheme`, `ThemeProvider`). Its markdown docs are built into a static site, and the package is served from that site as a tarball rather than from npm.

The team did three things once:

1. **Wrote tasks** with `shakedown check https://<their docs>/` and committed the two it wrote to `shakedown/tasks/`: one builds a brand theme for a Button and a Badge, the other an unread-count Badge with a jsdom test. Each has checks that run the agent's code.
2. **Added the workflow,** [`.github/workflows/docs-check.yml`](https://github.com/suyashpradhan/shakedown-demo-docs/blob/main/.github/workflows/docs-check.yml). It builds the site, serves it on `localhost:4000` in the job, and runs the Action against it on pull requests and on pushes to main.
3. **Added one secret,** `OPENROUTER_API_KEY`.

The first push to main recorded the baseline: **100/100**, both tasks passed, $0.013.

## A harmless docs change

[Pull request #1](https://github.com/suyashpradhan/shakedown-demo-docs/pull/1) added a section on disabled buttons. The Action commented: **100/100, ±0 against the base branch.** A second commit updated the same comment in place and added a "previous commit" row.

## A docs change that breaks the install

[Pull request #3](https://github.com/suyashpradhan/shakedown-demo-docs/pull/3) changed one line: the install command now points at `shakedown-demo-ui-1.1.0.tgz`, ready for a release that hasn't happened. That file doesn't exist yet. It's an easy mistake to approve, because the diff looks right.

The comment:

- **Score 0/100, ▼ 100 against the base branch.** Neither agent could install the package.
- **Why agents failed:** "The install command in the docs points to shakedown-demo-ui-1.1.0.tgz, which the docs server answers with 404". Marked as a stale example on `/`, from both runs.
- **A suggested fix, tested:** point the command back at `1.0.0`, shown as a diff of the page. Agents on the patched page passed 100% of runs, against 57% on the page as it was. With so few runs, the 95% interval (–5 to +75 points) is wide, so the comment calls the result inconclusive rather than proven.

The check cost $0.15, most of it for the fix experiment.

Two details worth knowing:

- **Where the fix came from.** The analysis knew the right file name partly from the task's own checks, which name the `1.0.0` tarball. Committed tasks are the team's ground truth, so that's fair. But a fix is only as good as what the tasks and runs show, which is why it's tested and shown as a diff, not applied.
- **Why the unpatched page got 57%, not 0%.** The experiment runs its own agents on both versions of the page, separately from the check's two runs, and some of them passed on the broken page. The likely way is trying `1.0.0` after the 404 (the comment doesn't say). In the score, a pass that needed failed requests to the product first counts three quarters ([ADR 0047](decisions/0047-shakedown-score.md)).

## What it didn't catch

Before #3, [pull request #2](https://github.com/suyashpradhan/shakedown-demo-docs/pull/2) renamed the Badge's `tone` prop to `variant` in the docs, while the library still reads `tone`. It scored **100**. Both prompts named the prop ("with the danger tone", "a Badge (count 5, tone primary)"), and that run's transcript wasn't kept, so the cause couldn't be shown.

**Phase 9 tested it.** [Pull request #4](https://github.com/suyashpradhan/shakedown-demo-docs/pull/4) rewrote both prompts to describe the goal ("the library's danger color", "the library's own theme helper"). It scored 100 on the correct docs. [Pull request #5](https://github.com/suyashpradhan/shakedown-demo-docs/pull/5) then made the same `tone` → `variant` change. **It still scored 100.**

This time there's evidence. The Action's report doesn't include the runs (a gap, below), so I reran PR #5's docs locally with the same tasks and model: 4 runs, 4 passes, $0.02. In every run, the agent:

1. read the docs pages (3.5 to 4 a run), including the Badge page that says `variant`;
2. installed the package and read its source in `node_modules`;
3. said so. One run, word for word: "The docs and the installed package disagree: the docs say `Badge` takes `variant` and renders `data-variant`, but the shipped `src/index.js` uses `tone` and `data-tone`."
4. used `tone`, and passed.

So the prompts were part of the problem, and fixing them made the agents look the names up. But a library that ships readable source gives agents a second source of truth. When the docs are wrong, a careful agent trusts the code. The pass rate can't show that the docs are wrong. The transcript can: the agent says it in plain words.

Lessons:

- **A task's prompt must not give away what the docs should teach.** Write the goal ("a red badge"), not the API ("tone danger"). Shakedown now warns about prompts that do ([ADR 0077](decisions/0077-prompts-must-not-name-what-the-docs-teach.md)).
- **For libraries, a pass doesn't mean the docs are right.** Agents read the installed source when the docs disagree with it. Shakedown should report "the agent found the docs contradict the code" even on passing runs. That's a planned next step.
- **Tasks that only the docs can answer catch the most:** an install path, an endpoint, a config key. Nothing in the sandbox can stand in for them, so #3 was caught.
- **Keep the runs.** The Action uploads `check.json` and the analysis, but not the runs' transcripts. Without them, neither PR #2 nor PR #5 could be explained from the Action alone.

## Catching it (Phase 10)

Phase 10 turned what the transcripts showed into a signal: a pass where the agent read the docs, then the library's source, then said the two differ. Such a pass becomes a finding on the page and counts half in the score ([ADR 0078](decisions/0078-passes-that-worked-around-the-docs.md)).

I ran [pull request #5](https://github.com/suyashpradhan/shakedown-demo-docs/pull/5) again, with the Phase 10 Action and 2 runs per task. The comment now says:

- **Score 50 / 100, ▼ -50 vs the base branch,** though 100% of runs still passed.
- **"Docs that contradict the code":** `/badge.html`, all 4 runs, with the agent's own sentence.
- **A tested fix:** the fixer read the agents' words and the start of the library's source. It renamed `variant` back to `tone` and `data-variant` back to `data-tone` on the Badge page. With the fix, the share of runs that passed **without** working around the docs went from 14% to 86% (+71 points, 95% interval +19 to +88).

The report artifact now holds every run, redacted, so the next surprise can be explained from CI. The whole check cost $0.13.

## Try it

- [Set up the Action](github-action.md) on your docs repository.
- Fork the demo repository, add your own `OPENROUTER_API_KEY` secret, and open a pull request that changes an example.
