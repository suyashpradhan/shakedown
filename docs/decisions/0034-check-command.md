# 0034. `shakedown check <url>`: generated tasks, one budget, and docs pages read

- Status: accepted
- Date: 2026-12-04
- Builds on: [0024](0024-orchestrator.md) (orchestrator), [0031](0031-proving-generated-tasks.md) (`generate`), [0032](0032-judge.md) (judge)

## Context

The spec's hero command is `shakedown check <url>`: generate → run → analyze → fix → verify → summary. Phase 2 ends with the first half, "`shakedown check <url>` gives verdicts for generated tasks". Analysis, fixes and verified lift are Phase 3.

Every part exists already: `runGeneration` writes and proves tasks, `runAll` runs agents on them, the judge reads passing runs. What's new is joining them for someone who has only a URL, which raises four questions:

1. **Where do the tasks go?** `generate` writes into `./tasks`, where `run` finds them. `check` is often the first thing someone tries.
2. **Is the judge on?** It isn't calibrated yet (ADR 0033).
3. **How is spend capped?** Writing tasks, the agents and the judge all cost money, and today each has its own limit.
4. **What does a pass mean?** A pass on a run that read no docs says the model already knew the API, not that the docs work.

## Decision

**`check` composes the existing pieces; it adds no new way to run anything** (`core/src/check-session/session.ts`, `runCheckSession`):

1. `runGeneration` reads the docs, writes tasks and proves each with its reference solution in the sandbox, exactly as `generate` does.
2. `runAll` runs the agents on the tasks that survived, with the check's models and repeats.
3. Code sums it up and writes `check.json`.

**Tasks go in the check's own folder:** `.shakedown/checks/<checkId>/tasks/`. `./tasks` is never touched, so trying `check` on a project has no side effects, and two checks never run on each other's tasks. The summary prints the folder and says to copy tasks into `tasks/` to keep running them. The generation record stays under `.shakedown/generated/` and the runs under `.shakedown/runs/`, where `generate` and `run` keep theirs. `check.json` points at both by id.

**The judge is off unless asked for.** `--judge`, or a config with a `judge` section, turns it on; `--no-judge` turns it off. That's ADR 0032's rule, kept until calibration shows the judge can be trusted.

**One budget, `--budget` (default $5), for everything:**

- Writing tasks may use all of it (its LLM gateway's limit is the budget).
- What's left goes to the runs. When the judge is on, it gets a quarter of that, and the agents the rest.
- A config's own limits still apply: the agents' `budget.maxUsdTotal` and the judge's `maxUsd` cap their shares.
- If writing tasks spent it all, no run starts; `check.json` says why and the command exits 2.

The agents' share is enforced the way `run` enforces any budget: between runs, so the runs already going can overshoot it a little.

**Docs pages read, counted in code** (`docsPagesRead`). For each run, from its `http.jsonl`: the distinct URLs on the docs host, at or under the docs root's path (or an `llms.txt` / `llms-full.txt` anywhere on that host), that got a 2xx response. Query strings, fragments and trailing slashes don't make a page distinct. Redirects, error pages, blocked and failed requests don't count. Each task, and the whole check, reports:

- pass rate, over runs that didn't hit an infrastructure error (as `run` does);
- the mean docs pages read, over the same runs;
- passes that read no docs, flagged in the summary: "the model may have known the API already".

**Defaults for someone with only a URL.** Without a config: Claude Haiku 5.5 as the agent (as the examples use), 3 repeats (one run per task says little about a pass rate), 6 tasks, 50 docs pages. With a config: its models and repeats. Flags override both.

**Exit codes.** 0 when the check ran: a low pass rate is check's finding about the docs, not a failure of the command. `--min-pass-rate` (default 0) makes it one for CI. 1 when no task survived, or below `--min-pass-rate`. 2 for bad input or a budget spent before any run. 3 when Docker or the key isn't ready, every run hit an infrastructure error, or the provider refused the key.

**Deferred:** `--json` (Phase 4), `--no-verify` and everything after the runs (Phase 3), and the Shakedown Score (Phase 3, in its own ADR).

## Alternatives considered

- **Write tasks into `./tasks`, like `generate`.** A later `run` picks them up, but every check adds tasks to the project, and a second check runs on the first one's tasks too. `generate` is the command for adding tasks to a project.
- **Judge on by default in `check`.** Generated checks are easier to game than hand-written ones, so `honest-work` matters most here. But an uncalibrated false fail blames the docs, and it adds a model call for every passing run. Revisit after the first calibration report.
- **Separate limits for generation, agents and judge.** More control, but three numbers to understand and no real total. The one number someone trying the tool cares about is what the whole thing can cost.
- **A fixed split (say a third each).** Generation's cost depends on the docs and is known before any run starts; giving the runs what's actually left wastes nothing.
- **Count every request to the docs host.** Assets, search APIs and the marketing site would count as "docs read". The docs reader already limits itself to the root's path; counting the same way keeps the two consistent.
- **Leave docs pages read to Phase 3.** Then check's first results couldn't tell "the docs work" from "the model already knew".
- **A new orchestrator for `check`.** `runGeneration` and `runAll` already do the work and are tested; `check` only decides budgets, folders and the summary.

## Consequences

- `check` costs real money by default (up to $5). The live test runs a small one: 1 task, 2 runs, capped at $1.
- Tasks from a check live under `.shakedown/`, which is gitignored. Keeping them is a deliberate copy.
- "Docs pages read" depends on the agent fetching pages through the proxy. An agent with docs built into its tools, or a search API on another host, would read docs this count misses. It's a lower bound, and the summary says so in its wording ("may have known").
- A docs site whose API lives at the same host and under the docs path would count API calls as pages. Rare, and visible in the run's `http.jsonl`.
- `check.json` is a first version of the spec's Report. Phase 3 adds findings, fixes and the score; Phase 5 bundles it for sharing.

## Changes after the Phase 2 review

- `runCheckSession` checks the start URL first. `https://exa mple.com` passed the CLI's `https?://` test and then crashed in `new URL()`, exiting 70 ("a bug") for a typo. It now exits 2 with `not an http(s) URL`.
- The check's folder is created only when `check.json` (or a task) is written, so a check whose docs can't be read leaves no empty `.shakedown/checks/<checkId>/` behind.

## Changes after ADR 0036

- A docs page read must be a GET, and under the docs root it must be served as a page (HTML, markdown, plain text, or no content type). When the docs sit at the root of the API's own host, API answers no longer count. An OpenAPI document anywhere on the docs host counts, like `llms.txt`.
