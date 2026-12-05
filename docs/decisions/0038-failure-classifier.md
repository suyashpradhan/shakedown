# 0038. Classifying failures: rules first, then a model that reads the docs

- Status: accepted
- Date: 2026-12-04

## Context

The spec says the analyzer must "classify root cause (rules first, LLM second)" into eight categories: `docs_gap`, `stale_example`, `misleading_error`, `sdk_bug`, `missing_capability`, `agent_limitation`, `environment` and `unknown`. Findings are grouped by category in the report, and the fixer (later in Phase 3) writes fixes for the ones the docs can address.

The first real check (esimadvice.com, 12 runs) found a gap in that list. All four failures did the work correctly and failed only a `noHttpErrorsFrom` check that the generator had added, after the agents made exploratory 404s (ADR 0030, fixed in 3dbcff3). None of the eight categories fits:
- `agent_limitation` blames the agent for work that was right;
- `environment` means the sandbox failed, and it didn't;
- `unknown` hides a cause we know.

The classifier also needs something to judge with. A run summary (ADR 0037) shows what the agent did, but not what the docs said. Without the docs text, a model can't tell "the docs don't say it" (`docs_gap`) from "the docs say it and the agent didn't read it" (`agent_limitation`). Those are the two categories that matter most, because one leads to a docs fix and the other doesn't.

## Decision

**A ninth category, `task_defect`: the task itself is at fault.** That covers a check stricter than or different from what the prompt asks, an impossible requirement, or a wrong expected value. **This deviates from the spec.** It is reported apart from the other findings and never counted against the docs: a task defect says Shakedown's test was wrong, not the product. Categories live in `schemas/src/analysis.ts` (`FindingCategorySchema`).

**Rules first** (`core/src/analyze/rules.ts`). Code classifies the failures it can explain with certainty, at no cost and with no model call. Each rule is narrow on purpose: a rule that fires wrongly hides a real docs problem behind a confident label. They run in this order:

| Rule | When | Category |
|---|---|---|
| `sandbox_error` | Shakedown's runner or proxy reported an error step (not the agent's own error) | `environment` |
| `host_unreachable` | Every request to one of the task's hosts failed before any response (DNS, TLS, connection). Blocked requests and model calls don't count | `environment` |
| `strict_process_check` | Checks failed, every failed check was a process check, and every one was `noHttpErrorsFrom` | `task_defect` |

The sandbox comes first, because a broken sandbox explains whatever else went wrong. `strict_process_check` requires `onlyProcessFailed`, not just "every failed check is `noHttpErrorsFrom`". If no check failed at all (a run cut off before its checks ran), `[].every(…)` would be true and the rule would blame the task.

A failed `httpRequestMade` is deliberately **not** a rule, even when the output passed. The agent may have hard-coded the answer, or found the data some other way the docs suggest. Telling those apart needs judgment.

**Then a model** (`core/src/analyze/classifier.ts`), for every failed or incomplete run no rule claims. Default model: `anthropic/claude-sonnet-5.5`, temperature 0, one call per run, through the LLM gateway (budget, cache, secret guard; ADR 0028). It sees:
- the task prompt, and what the task says it needs from the docs;
- the run summary: outcome, counts, every check with its kind and result, the failure step with its rule and context, and the timeline. Steps are labelled `S12`;
- **docs pages, labelled `P1`, `P2`…: the pages the task was written from, then the pages the agent read**, taken from the check's saved page map (`generated/<id>/pages.json`). Pages are matched by host and path, ignoring a trailing slash, `.md`/`.mdx` and `/index`. At most 6 pages and 30,000 characters in total, shared equally; a cut page says so. Each page says whether the task came from it and whether the agent read it. If no page map exists, the prompt says no docs text is available, and the system prompt tells the model it then can't tell `docs_gap` from `agent_limitation`.

It answers with a category, a confidence (high, medium, low), a one-line root cause, an explanation, the labels it relies on, and the docs page where a fix would go. As with the judge (ADR 0032), code checks the answer:
- citations not shown to it are dropped and kept in `unknownCitations`;
- **an answer that cites nothing real becomes low confidence**, and its explanation says so;
- the docs page must be a `P` label that was shown, and it is stored as that page's URL.

A failed call, a spent budget or a file error comes back as `skipped` with the reason; it never throws away the analysis of other runs. Programming errors and the secret guard still throw.

**Untrusted text is defused, not just fenced.** The run sits between `<run>` and `</run>`, and the docs between `<docs>` and `</docs>`; the system prompt says both are data. Writing this step showed that fencing alone doesn't hold: an agent that prints `</run>`, or a docs page that contains `</docs>`, appears to close the fence early. `core/src/fence.ts` (`fenceSafe`) turns the prompts' own tag names (`task`, `run`, `docs`, `page`) into `&lt;run` and similar inside untrusted text, so only the prompt's tags open and close a fence. **The judge (ADR 0032) had the same gap and now uses it too.** Its test had checked only that the real closing tag came last, which held even with the injected tag present.

**Each classification records its source:** `rule` (with the rule's id, high confidence, cost 0) or `model` (with the model id, cost and whether it came from the cache), plus the failure step from the summary. It is a `RunClassification` in `schemas/src/analysis.ts`. Like the summary, it isn't saved yet; `shakedown analyze` (3.6) saves both.

## Cost

**Measured: $0.0067 per call** with Sonnet, from the live test (`classifier.live.test.ts`, 2026-12-04: $0.0134 for two calls). Those prompts are small: a short run and one short docs page. A real esimadvice prompt was 11,517 characters plus a 2,324-character system prompt (roughly 3,500–4,000 input tokens). A run showing six full pages approaches the 30,000-character docs cap (about 10,000 input tokens), and output is capped at 1,500 tokens. Cost grows with input, so expect real calls to cost several times the measured figure. The earlier estimate of $0.02–0.05 per call is a plausible ceiling but still unmeasured on real failures, because every real failure so far was claimed by a rule. Runs that pass, and runs a rule claims, cost nothing.

## Alternatives considered

- **Keep the spec's eight categories** and file the esimadvice failures as `unknown` or `agent_limitation`. Either is wrong, and both would send a broken test to the fixer as if it were a docs problem.
- **Model only, no rules.** Simpler, but it pays for what code already knows. A model can also be talked out of a fact: `noHttpErrorsFrom` failing alone is a task defect every time.
- **More rules**, such as "the docs page holds the URL and the agent never fetched it, so `agent_limitation`". Deciding whether a page "holds" what was needed means reading it, and that is the model's job. Rules stay where code is certain.
- **Show the model every docs page.** EyeWall's OpenAPI page alone is 44,453 characters (ADR 0036), so a whole site doesn't fit. Showing only pages the agent read misses the case that matters most: the page that had the answer and went unread.
- **Show no docs, only the run.** It's cheaper, but the model would then guess between the two categories that decide whether a fix is written.
- **Escape all `<` and `>` in untrusted text.** It's safe, but it mangles code and HTML in the run and the docs, which the model needs to read as written. Defusing only the four tag names the prompts use is enough.

## Consequences

- On the real esimadvice check, all four failures come out as `task_defect` by `strict_process_check`, at no cost, each pointing at the first exploratory 404.
- Planned for the steps that use this: the report shows task defects in their own section, the fixer skips them, and the Shakedown Score doesn't count them against the docs. None of those exist yet.
- The model path is unproven on real failures, and so is its cost. It needs a real target where agents fail for reasons in the docs. EyeWall, now readable (ADR 0036), is the next candidate.
- Classifier accuracy isn't measured. The judge has a calibration set (ADR 0033); the classifier needs one too before its labels drive anything automatic. Until then, a low-confidence label is a reason to read the run, not to act.
- A rule can be wrong. Every rule-made label names its rule and gives its explanation and evidence, so a wrong one is visible and the rule can be narrowed.
