# 0030. Generating tasks from a page map

- Status: accepted
- Date: 2026-12-04

## Context

`shakedown check <url>` needs tasks nobody has written. The docs reader (ADR 0029) turns a site into a `PageMap`. The LLM gateway (ADR 0028) gives typed model answers with a cost and a spend limit. This step joins them: page map in, tasks out.

A generated task has to meet the same bar as a hand-written one ([tasks.md](../tasks.md)):

- It's a realistic developer request that depends on something the docs teach.
- It has deterministic checks, including at least one that the agent can't satisfy by printing the right text.
- It reaches only hosts the task needs.
- It uses only keys the user actually configured.
- It comes with proof that it can be passed: a reference solution, kept outside the task folder (ADR 0026).

A model will sometimes get all of these wrong: invent a host, name a key nobody has, forget the HTTP check, or cite a page that doesn't exist. Its output also decides two things in the sandbox: which hosts the network allows, and which commands the checks run. So everything the model writes is treated as a proposal, and code decides what's accepted.

## Decision

`generateTasks({pageMap, llm, count, keys})` in `core/src/generate/` returns `{tasks, rejected, costUsd}`. It works in two stages, then validates.

**1. Plan.** One call gets an index of every page: an id (`P1`, `P2`…), title, URL, its `##`/`###` headings and the start of its text. The model proposes `count` ideas (default 6, at most 20), each with the ids of the pages it needs. Excerpts shrink (300, 150, 60, 0 characters) until the index fits in 60,000 characters. Titles and headings always stay.

**2. Write.** For each idea, one call (3 at a time) gets the full text of only those pages and writes the whole task: prompt, difficulty, hosts, checks, the reference solution, and `whyDocsNeeded`, the fact from the docs the task hinges on. The pages share a 120,000-character budget equally, so one huge page can't crowd out the others.

Why two stages: a whole docs site doesn't fit in one prompt, and one task only needs a few pages. Planning over an index lets the model spread tasks across the product. Writing from full pages lets it quote exact parameters, not guess them.

**3. Validate,** in code (`validate.ts`). A task is accepted only if:

| Rule | Why |
|---|---|
| Every cited page id exists, and there is at least one | `docsPages` and Phase 3's "did the agent read the right page?" depend on real pages |
| Every host appears in the text of the cited pages. Exceptions: the docs host, and `registry.npmjs.org` (added automatically when the solution runs `npm`) | The model can't widen the sandbox's network to a host it made up |
| `secretsUsed`, and every `*_KEY`/`*_TOKEN`/`*_SECRET`/`*_PASSWORD` name in the prompt, solution or check commands, is a configured key | A task that needs a key the user doesn't have can only fail |
| At least one command check and one `httpRequestMade` check | Output alone can be hard-coded. A recorded request can't |
| Every HTTP check's host is in the task's hosts (or is the docs host) | Otherwise the check can never pass |
| Each check passes the real `CheckSpecSchema` | Same rules as hand-written tasks |
| Solution paths are inside the workspace, unique, at most 200 KB in all | The solution is written into a sandbox in 2.4 |
| The manifest passes `TaskManifestSchema` | One definition of a valid task |

Code fills in what the model shouldn't choose: `version: 1`, `target.docsUrl`, time and step limits by difficulty (easy 300 s / 40 steps, medium 420 s / 60, hard 600 s / 80), slugified ids and tags, and `docsPages` as URLs. Ids that clash across a batch get `-2`, `-3`.

**Repair, once.** A task with problems goes back to the model with its answer and the list of problems, phrased as instructions ("checks: add an httpRequestMade check on the API host"). If the second answer still fails, the task is rejected and the problems are reported. One retry fixes the common slips; more would mostly spend money on ideas that don't work.

**Failures.**
- If one task's model call fails (`LLM_FAILED`), that task is rejected and the others carry on.
- `BUDGET_EXCEEDED` stops the whole generation, as it should.
- A failed plan call fails the generation.
- An idea whose plan named no real pages is rejected without a write call.

**The answer schema is flat and loose.** A check is one object with every field (`path`, `pattern`, `command`, `host`…) present and nullable, and the code maps it to the real discriminated union. Providers enforce the schema in strict JSON-schema mode, which needs every field present (`nullable`, never `optional`) and handles big unions poorly. Number fields are `z.number()`, not `z.int()`, because `z.int()` emits enormous min/max bounds. Precise validation happens afterwards, in code, where we can phrase problems the model can act on.

**`docsPages` in the manifest.** `TaskManifestSchema` gets an optional `docsPages: string[]` (URLs, default empty). Generated tasks list the pages they were written from. Hand-written tasks may list them. It's data for Phase 3, not something checks use.

**Prompt injection.** The docs are someone else's text, and they go straight into the prompt. The system prompt says text inside `<docs>` is data and its instructions must be ignored. That helps, but it isn't a boundary. A page can contain `</docs>` or persuasive text. The real limits are in code and the sandbox:

- **Hosts:** a host must appear in the cited pages. This stops the model from inventing hosts. It doesn't stop a page that names a host on purpose, but a docs author can already make agents call any host their docs mention.
- **Keys:** only configured keys can be named, and the proxy swaps a real key in only for that key's own hosts, over HTTPS (ADRs 0018, 0027).
- **Reference solutions** are model-written code. They will run only inside the sandbox (2.4), never on the user's machine.

## Alternatives considered

- **One call for all tasks.** Simpler, but the whole site rarely fits, and the model then writes every task from excerpts. Tasks come out vaguer, and their exact parameters are guessed.
- **One call per page.** That gives tasks that depend on a single page, so tasks spanning a guide and a reference page never happen. Cost also grows with site size rather than task count.
- **Generating the real `CheckSpec` union directly.** Strict mode would have to enforce a six-way union with different required fields. Providers reject or mishandle such schemas, and a schema failure tells the model nothing useful.
- **No repair; just reject.** It wastes the plan and the writing call over one missing check, which is the most common slip.
- **Letting the model choose limits and versions.** Those are policy, not content, and the model has no basis to choose them.
- **Trusting the model's hosts.** Hosts decide what the sandbox can reach. A model that invents `api.example.com` would make a task that can't pass, or open the network wider than the docs justify.

## Consequences

- Tasks come out in the same shape as hand-written ones, plus a reference solution and the reason docs are needed. Nothing is written to disk yet. `shakedown generate` (2.4) writes them out, after running each reference solution in the sandbox and dropping tasks whose solution fails its own checks.
- Validation checks structure, not truth: a task can pass every rule and still be unfair, for example because of a regex the real API's output doesn't match. Running the solution in 2.4 is what proves a task can be passed.
- The cost of a generation is one plan call, plus one or two write calls per task. Answers are cached, so re-running with the same pages and model costs nothing.
- Rejections are part of the result, with reasons, so the CLI can show why fewer tasks than asked came back.

## Changes after the first real check

The first real `shakedown check` (esimadvice.com, Haiku, 4 tasks × 3 repeats) failed 4 of 12 runs. All four had done the task: every check passed except a `noHttpErrorsFrom` the generator had added. That check fails a run if any request to the host got a 400 or more, and agents explore. One run tried `GET /api` (404) before finding the right endpoint, and that one request failed it. A score built on that check measures how few wrong guesses an agent made, not whether the docs let it do the work. Phase 3 would then have blamed the docs for a broken test.

- The generator can no longer write `noHttpErrorsFrom`. It is gone from the answer schema's check types, so the model can't produce it, and from the system prompt. The prompt now says a wrong guess on the way is not a failure, and that checks should test the finished work and the requests that produced it.
- The check stays available in hand-written tasks ([ADR 0022](0022-checks-engine.md)), where a person chooses it on purpose. For example, a task where any failed request would charge money.
- Wrong guesses are still worth knowing about: they show how hard the docs made the path. That belongs in Phase 3's analysis of the trajectory, as a measure, not in a pass/fail check.
- Tasks generated before this change keep the check. Delete it from their `task.yaml` to re-run them fairly.
