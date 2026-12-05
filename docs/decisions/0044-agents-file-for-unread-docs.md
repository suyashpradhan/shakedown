# 0044. An AGENTS.md for agents that never read the docs, and classification in turn

- Status: accepted
- Date: 2026-12-05

## Context

The Entur check with two small models (`.shakedown/checks/20261204-182216-developer-entur-org-64a5`: `openai/gpt-4.1-nano` and `mistralai/mistral-small-3.2-24b-instruct`, 6 tasks, 3 repeats) passed 0 of 36 runs for $0.90. It showed two gaps.

**1. No fix for agents that never opened the docs.** The analysis made 4 findings, all `agent_limitation`. ADR 0041 gives that category no fix ("the docs had what was needed and the agent missed it"), so the check proposed nothing and no lift could be measured. The runs show why the agents missed the docs:
- They tried Google 54 times (blocked by the sandbox) and github.com 9 times.
- nano fetched `developer.entur.org/` 8 times but never the journey planner pages under the docs root.
- mistral used no tools in 5 runs, and 8 runs made no request at all.

In each of the 4 findings, every run has `docs.pagesRead` 0, and no run fetched llms.txt or the OpenAPI document. A docs patch can't reach an agent that never opens the docs. A file in its workspace can: OpenCode reads `AGENTS.md` before it starts. ADR 0041 left this open: "an AGENTS.md might help an agent that skipped the docs. Revisit once real checks show how common it is." This check is the case.

**2. The classifier's budget ran out on the first tasks.** Failed runs were classified in run order, 4 at a time. The budget was spent after 14 runs, on the first 2 tasks. The other 22 runs were skipped, and 4 of the 6 tasks had no run classified at all. So findings could only come from the tasks that happened to run first.

## Decision

**An `agent_limitation` finding whose runs never read the docs gets an `AGENTS.md`** (`planFix` in `core/src/fix/fixer.ts`, new plan `agents_file`):
- **The rule:** every run of the finding has a summary, and none read a docs page, llms.txt or the OpenAPI document (`noRunReadDocs`). One run that read anything means the docs reached the agents, and the finding keeps ADR 0041's "no fix".
- **A run with no summary doesn't count as unread.** Without summaries (a caller that doesn't pass them), the old plan stands.
- **Only `agent_limitation`.** Other categories keep their plans: a `docs_gap` whose runs read nothing still gets a patch, because the classifier said the docs lack the fact.
- **The fixer is told why.** The system prompt says none of the runs read the docs, so a patch can't reach them. It asks for an `AGENTS.md` under 4,000 characters: where the docs and API reference are (using the URLs of the pages shown), how to call the API (base URL, auth, required headers or parameters), and to read the docs before writing code. As with every fix, facts come only from the pages shown, the runs or the reference solution.
- **The model sees the same pages as for `docs_or_agents`:** the tasks' docs pages and the start page, with the rest listed by title.
- **Code refuses a page patch** for this plan, with the reason, and sends it back once like any broken answer.
- `fixCheck` and `selectFindings` pass the analysis's summaries, so these findings count as fixable for `--limit` and for `check`'s top 3.
- Experiments need nothing new: an `AGENTS.md` fix already goes into the fix arm's workspace (ADR 0042).

**Failed runs are classified one task and model at a time** (`inTurn` in `core/src/analyze/analysis.ts`). The order is the first failed run of each task-and-model group, then the second of each, and so on. Groups keep the order they first appear in. If the budget runs out, every group already has runs classified. Results are saved in run order, so `analysis.json` reads the same as before.

**The overshoot stays.** That analysis spent $0.40 against a $0.30 classifier limit. The gateway checks the limit before each call, and up to 4 calls run at once (`ANALYSIS_CONCURRENCY`). Each can finish after the limit is reached, so the total can pass it by up to 4 calls, about $0.10 here. The gateway documents this, and `maxOutputTokens` bounds it. Reserving a call's maximum cost up front would stop it, at the price of stopping early when calls cost less. No change for now.

## Alternatives considered

- **An `AGENTS.md` for every `agent_limitation`.** When the agents read the docs and still failed, a pointer to the docs adds nothing they lacked. Fixing it would need guidance on how to use the docs, which is closer to coaching the agent than fixing the product.
- **Count `developer.entur.org/` (outside the docs root) as reading the docs.** The page agents fetched there is a landing page, not the docs the tasks need. Counting it would hide the problem the fix is for.
- **A threshold (for example, most runs read nothing).** That's harder to explain and to defend in a report. With "none", the reason is plain: no run read the docs, so no patch can work. Revisit if real findings mix the two.
- **Classify the cheapest runs first, or sample at random.** In turn is predictable, and it spreads the budget, which is what was missing. Sampling would make reruns differ.
- **A higher default classifier budget.** It would only move the cliff. Order still decides which tasks are left out.

## Consequences

- In the Entur check, all 4 findings would now get an `AGENTS.md`, and `verify` can measure whether it lifts the pass rate. That would be the first lift measured on a real target.
- An `AGENTS.md` written for these findings could tell the agent where to look, but not whether it looks. A small model that uses no tools gains nothing from it, and the experiment will show that as no lift.
- A fix that works shows an agent problem, not a docs problem: the docs were never read. The report must say so. The finding stays `agent_limitation`, and the fix is an `AGENTS.md`, not a docs patch.
- Reruns of `analyze` with the same cache classify runs in a different order, so a partial analysis may skip different runs than before. Complete analyses are unchanged.
- ADR 0041's note on `agent_limitation` is amended here.

## Result (2026-12-05)

The first real lift. `verify agent-limitation-9409593f-agents` on the Entur check (`experiments.json`, experiment `20261205-112250-agent-limitation-9409593f-agents`):
- **The result:** 0/10 → 4/10 on `entur-oslo-s-next-departures`, a lift of +40 points with a 95% interval of [+4, +69]. It holds across repeats.
- **By model:** gpt-4.1-nano went 0/5 → 3/5, and mistral-small-3.2-24b 0/5 → 1/5.
- **Cost:** $0.91 for 20 runs.
- **Same tasks:** the experiment re-ran the finding's own task, so the lift is labelled optimistic.

This fix was the only one of the four left after ADR 0045's guard that had no task values, no fitted counts and no remarks about the sandbox. The other three weren't verified.

**How it worked.** It didn't send agents to the docs:
- 1 of the 10 fix-arm runs fetched a docs page, and 1 of the 10 baseline runs did.
- What changed was the call. In the baseline, 1 run got a 200 from the v3 GraphQL endpoint, without the `ET-Client-Name` header. In the fix arm, 6 runs got a 200, and every one of them sent the header.

So the `AGENTS.md` worked by carrying the docs' facts (the endpoint, the required header, the query shape) into the workspace. Pointing at the docs did nothing measurable. The report should say "an `AGENTS.md` with the docs' key facts", not "agents now read the docs".

**Cost.** Two mistral runs in the fix arm looped until the 7-minute limit:
- one ran `node departures.mjs` and `cat departures.mjs` 163 times, $0.45;
- the other edited and re-ran the script 68 times, $0.34.

Each model call carried up to about 45k tokens. Together they were 86% of the experiment's cost. A run has no cost limit of its own; budgets are checked between runs.
