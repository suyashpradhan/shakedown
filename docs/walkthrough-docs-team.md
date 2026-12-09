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

Before #3, [pull request #2](https://github.com/suyashpradhan/shakedown-demo-docs/pull/2) renamed the Badge's `tone` prop to `variant` in the docs, while the library still reads `tone`. It scored **100**. The agent's test printed `tone: neutral`, so it went back, found `tone` in the package's source and passed, with no failed requests along the way.

That's the limit of scoring outcomes: an agent that works around wrong docs by reading the code passes. Users' agents often can do the same, so it isn't wrong to pass it, but it's a regression a reviewer still needs to see. Tasks that only the docs can answer (an API, an install path, a config key) catch more.

## Try it

- [Set up the Action](github-action.md) on your docs repository.
- Fork the demo repository, add your own `OPENROUTER_API_KEY` secret, and open a pull request that changes an example.
