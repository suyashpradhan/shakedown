# 0041. The fixer: one grounded change per finding

- Status: accepted
- Date: 2026-12-04

## Context

The spec defines a Fix as "a proposed patch to docs content, a skill/AGENTS file, or an error message". The fixer must "generate patches grounded in the exact docs page/step that caused the failure". Then an experiment applies the fix, by having the proxy serve the patched page in place of the live one, or by injecting a file into the workspace, and measures lift. The dashboard shows each fix as a before/after diff with its target page and rationale. `check`'s summary shows "top 3 findings with one-line fixes".

So a fix has to be three things at once:
- **reviewable** by a maintainer as a small diff;
- **applicable** by code to the page Shakedown read, with nothing left to guess;
- **honest**: every fact in it must come from evidence, or the experiment measures a made-up API.

The input is a finding (ADR 0039): a category, a fix target (a docs page, the task, Shakedown's setup, or `unlocated`), root causes and runs with their failure steps. The analysis saved the runs' summaries (ADR 0040). The generation saved the docs as read (`pages.json`) and each task's reference solution, which passed every check against the live API.

## Decision

**One fix per finding, chosen by category and target** (`planFix` in `core/src/fix/fixer.ts`):

| Finding | Fix |
|---|---|
| `docs_gap` or `stale_example` on a page Shakedown read, not an OpenAPI document | A patch to that page |
| `docs_gap` or `stale_example` with no page, or a page that can't be patched | The model picks a page shown in full, or writes an `AGENTS.md` if none fits |
| `misleading_error` | A proposed error message, marked not verifiable: it lives in the product, so re-running agents can't test it |
| `task_defect`, `environment`, `agent_limitation`, `sdk_bug`, `missing_capability`, `unknown` | None, with the reason. No model is called |

**A docs patch is a list of anchored edits.** Each edit quotes text from the page and either replaces it or inserts after it. Code applies them to the page's markdown in `pages.json` and refuses:
- a quote that isn't on the page, or occurs more than once (the model is told to quote more);
- overlapping edits, an edit that changes nothing, or a patch that leaves the page as it was;
- more than 6 edits, or more than 3,000 characters added.

A quote the model copied with the prompt's fence escaping (`&lt;page`) is matched with the escaping undone. The fix stores the edits, the page's hash (so a changed page is noticed before an experiment serves the patch) and a unified diff made with the `diff` package.

**What the model sees** (`fixerPrompt`):
- the affected tasks' prompts and what each needs from the docs;
- the finding's category and root causes;
- up to 3 of its runs, with failed checks, the failure step and the steps around it, and the timeline, each step labelled `R1.S12`;
- the page to patch, in full up to 40,000 characters. When choosing, it sees the tasks' pages and the docs root, sharing 30,000 characters, plus a list of the other pages by title;
- the reference solution (`REF`), up to 8,000 characters.

Everything from outside is fenced and defused, as in the judge and classifier.

**Why show the reference solution.** It's the one source that is known to work against the live API. Without it the fixer has only the docs (which have the gap) and the agents' failed guesses, so it would have to invent the missing fact. The prompt says to state facts only from the docs shown, the API's answers in the runs, or the solution.

**Rules code checks on every answer:**
- **Grounded:** at least one step of a run must be cited, and cited labels must have been shown. Unknown labels are kept apart.
- **Not the task's answer:** a fix may not share 8 words in a row with a task's prompt. A docs fix that restates the task would raise the pass rate without helping anyone else.
  - **Amended by [ADR 0045](0045-fixes-without-task-values.md):** nor may it contain the task's own ids or file names, even ones the docs use. The first real fixes put the tasks' stop ids into ready-made queries, which the 8-word check can't see.
- **The right kind:** a page patch on the finding's page when one is named; an `AGENTS.md` only when choosing is allowed, and under 4,000 characters.

**One repair.** An answer that breaks a rule is sent back once, with the problems listed, as the generator does (ADR 0030). A second bad answer makes the fix `rejected`, with the problems. A failed call or a spent budget makes it `skipped`.

**Saved as `fixes.json`** beside `analysis.json`: one record per finding asked about, in finding order (`CheckFixesSchema`). A record is `proposed`, `rejected`, `skipped` or `not_fixable`. A proposed fix's id is the finding's plus its kind: `docs-gap-3f2a1c9e-patch`, `-agents` or `-error`. Fixing again replaces the records of the findings it was asked about and keeps the others. Records of findings a newer analysis no longer has are dropped.

**`shakedown fix [findingId]`** fixes one finding or all of them, for `--check <id>` or the newest check, within `--budget` (default $1). It needs the model key: there is no rules-only fixer.

**`check` writes fixes at its end**, unless `--no-fix` or `--no-analyze`:
- the fixer gets a tenth of what's left after writing tasks, taken from the agents' share;
- it writes fixes for the top 3 fixable findings; findings with no fix ranked above them are recorded too, at no cost;
- each fix shows in one line under its finding;
- `check.json` gets `costUsd.fixes`.

**Not verified yet.** Every fix is a proposal until an experiment (next step) re-runs its tasks with it applied.

**Dependency:** `diff` 9.0.0 (jsdiff), BSD-3-Clause, no dependencies, ships its own types. It renders before/after diffs now and in the dashboard later.

## Alternatives considered

- **The model rewrites the whole page.** It's simple to apply, but it costs output tokens in proportion to the page, can quietly change unrelated text, and a reviewer has to diff it to trust it.
- **The model writes a unified diff.** Models misplace line numbers and context, so many diffs wouldn't apply. Quotes are easier for a model to get right and for code to check.
- **A docs patch and an `AGENTS.md` for every finding**, so experiments compare them. That doubles fixer and experiment cost before there's evidence that the comparison matters. It can be added per finding later.
- **Hide the reference solution** to avoid leaking the task's answer. The fixer would then invent facts the docs lack, which is worse than the risk it avoids. The 8-word check catches copied task wording; copied solution code is allowed, because a docs example often should contain the real endpoint.
- **A model judges whether a fix is task-specific.** It costs another call and can't be checked. The overlap check is crude but deterministic; experiments on held-out tasks are the real test.
- **Write our own line diff.** It's about 60 lines, but it's a solved problem with edge cases (hunks, context, no trailing newline) that jsdiff already handles.

## Consequences

- Patches apply to the page as Shakedown read it: markdown as served, or the main content of an HTML page converted to markdown. When the experiment serves a patched page, it must serve the unpatched version the same way to the baseline. Otherwise the change of format, not the fix, could explain the lift. Experiments (3.8) decide this.
- Lift measured on the same tasks that produced the finding is optimistic: the fixer saw those tasks. Held-out tasks would measure it fairly; that's a decision for experiments.
- OpenAPI documents can't be patched, because the text the fixer sees is markdown written from the JSON or YAML. A gap in the spec gets a patch to another page or an `AGENTS.md`.
- `agent_limitation` gets no fix, though an `AGENTS.md` might help an agent that skipped the docs. Revisit once real checks show how common it is.
  - **Amended by [ADR 0044](0044-agents-file-for-unread-docs.md):** an `agent_limitation` finding whose runs never read a docs page, llms.txt or the OpenAPI document now gets an `AGENTS.md`. The Entur check with two small models had 4 such findings and no fix.
- On the real esimadvice check both findings are `task_defect`, so `shakedown fix` writes two `not_fixable` records and calls no model. The model path, the cost of a real fix and how often the first answer breaks a rule are unmeasured until `fixer.live.test.ts` and a check with docs findings run.
- `fixer.live.test.ts` ran on 2026-12-04 against Sonnet 5.5, on the small esim.test fixture page. Both fixes were accepted on the first attempt: one for a finding that names the page ($0.0062), and one for an unlocated finding, where the model chose the page over an `AGENTS.md` ($0.0066). Each edit was a single `insert_after` that applied cleanly. Each stated only facts from the page, the runs or the reference solution, and the second said it left the response shape out because the evidence didn't show it. Real pages are longer, so expect more per fix. How often a first answer breaks a rule on real findings is still unmeasured.
