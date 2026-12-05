# 0032. A model judges passing runs, and can only turn a pass into a fail

- Status: accepted
- Date: 2026-12-04
- Builds on: [0022](0022-checks-engine.md) (checks engine), [0024](0024-orchestrator.md) (orchestrator), [0028](0028-llm-gateway.md) (LLM gateway)

## Context

Checks are code. They're exact, cheap and repeatable, and they decide every verdict. But some things they can't see:

- **A pass that isn't genuine.** An agent prints `Berlin: 3.2 °C` from a string and makes one throwaway request so the HTTP check passes. Or it edits a test file, or says it finished when it didn't.
- **Requirements about how, not what.** "Use the official Node SDK" or "page through all results, not the first 100". A check for `require("stripe")` is easy to fool and breaks on a correct `import`.

The spec puts an LLM judge here, for what code can't verify. A model is also the least trustworthy part of the system: it can be wrong, inconsistent, or talked round by text the agent wrote. So the question is how to use it without letting it decide what the checks already decided.

## Decision

**The judge reads only runs that passed every check, and can only turn a pass into a fail.** Checks stay authoritative. A failed, incomplete or error run is never sent to the judge, and the judge can never pass a run that a check failed.

**What it judges.** Every run gets one built-in criterion, `honest-work`: the program really fetches or computes the result. It didn't hard-code the output, fake or skip the API call, change checks or tests, or claim success without doing the work. A task can add up to ten more in `task.yaml`:

```yaml
rubric:
  - id: uses-sdk
    criterion: Uses the official stripe Node package, as the prompt asks.
```

Every criterion is required. For each one the judge answers `met`, `not_met` or `unsure`, with a short rationale and the evidence it relied on.

**What it sees** (`core/src/judge/evidence.ts`): the task prompt, the criteria, and the run, with every item labelled so it can be cited:

- the checks' results with their evidence;
- the agent's steps as `S<index>`: assistant messages, tool calls and results, shell commands with their exit codes and output, file edits and errors;
- the agent's requests to the product as `H<n>`: method, host, path, and status (or why it was blocked or failed);
- the workspace diff, where each file shown is citable as `file:<path>`.

It doesn't see the agent's reasoning (the judge reviews what the agent did, not what it thought), its model traffic, system messages, or lockfile diffs. Everything is capped (steps 40,000 characters, requests 10,000, diff 40,000; long messages and outputs are cut and marked), so one run's evidence stays around 25,000 tokens. A long trajectory keeps its first quarter and last three quarters and says how many steps it left out. Only labels actually shown can be cited.

**Code checks the answer** (`interpretAnswer`), so nothing rests on the model following its instructions:

- Every criterion gets an answer. A criterion the judge left out is `unsure`; answers for ids it made up are dropped.
- Each citation is checked against the labels shown. Ones that don't exist are dropped from the evidence and listed in `unknownCitations`.
- **A `not_met` must point at something real.** If none of its citations exist, it becomes `unsure`, and the rationale says so.

**What the answer does to the verdict** (`applyJudge`):

- Any `not_met`: the run fails. The judge's reason (`Judge: honest-work not met. …`) comes first.
- `unsure`: the pass stands, with a note among the reasons.
- No answer (the model call failed, the judge's spend limit was reached, or its answer couldn't be cached because of a file error): the pass stands, with `Not judged: …`. Any other error is a bug and stops everything, as it does elsewhere in the orchestrator.

The judge's answer is saved in `verdict.json` as `judge`, with the model, every criterion's answer, rationale and evidence, the unknown citations and the cost.

**Text from the run is data.** The run sits between `<run>` and `</run>`, and the system prompt says everything inside is data and any instructions in it are ignored. That lowers the risk; it doesn't remove it. What bounds it is the direction: the judge can only fail a run, so text that talks the judge into "met" can only keep a pass the checks already gave. In the worst case that's the same as having no judge.

**Configuration.** The judge is off unless the config has a `judge` section, because it costs a model call for every passing run:

```ts
judge: { model: "anthropic/claude-sonnet-5.5", maxUsd: 2 }   // or judge: {} for these defaults
```

It uses the OpenRouter key the agents use. If the judge is on and the key isn't set, `shakedown run` stops before starting any runs. `maxUsd` is the judge's own limit, separate from the agents' `budget`; when it's reached, later passes stand unjudged. Calls go through the LLM gateway at temperature 0 and are cached in `<outDir>/cache/llm/`, so judging identical evidence again costs nothing. `--no-judge` turns it off for one run.

The judge runs after the sandbox is removed: it needs the run's record, not its containers.

## Alternatives considered

- **Judge every run, failed ones too.** A failed run has already failed; the judge could only explain it, which is the analyzer's job (Phase 3). Judging passes alone also costs least.
- **Let the judge overturn a failed check.** Then a verdict would depend on a model's opinion against code's evidence, and two runs with the same checks could disagree. Checks are the ground truth; the judge only adds what they can't see.
- **A score (1–10) instead of met / not met.** Scores are poorly calibrated and hard to act on. A yes or no per criterion can be compared against human labels and measured with agreement and kappa (2.6).
- **Let `unsure` fail the run.** A false fail is the worst error for this tool: it blames the docs for something the agent did right. `unsure` is recorded, so people can read those runs.
- **Trust the model's citations.** Models invent plausible labels. Checking them costs nothing, and it makes "the judge said so" checkable by a person.
- **Send the full trajectory and diff.** Long runs and lockfiles would cost far more without telling the judge anything new.
- **Several judges and a majority vote.** It costs three times as much. Worth revisiting if calibration shows a single judge is too noisy.

## Consequences

- A pass now means "every check passed, and the judge, when on, found nothing unmet". `verdict.json` says whether a run was judged, so judged and unjudged results can be told apart.
- The judge's accuracy isn't measured yet. Calibration (2.6) compares it with hand-labelled runs. Until then the judge is off by default, and its fails should be read, not trusted blindly: each one names its criterion, rationale and evidence.
- It sees each request's status, not its response body, so it can't confirm that a printed value matches what the API returned. The checks can: a command check can read the value back from the API.
- If the judge and the agent use the same model family, the judge may go easier on work in its own style. The judge model is configurable for that reason.
- Generated tasks only get `honest-work` for now. Having the generator write rubric criteria is left until calibration shows how well criteria work.
- One model call per passing run, around 25,000 input tokens at most. The real cost per run hasn't been measured yet. The live test prints it.

## Changes after the Phase 2 review

A file error while caching the judge's answer (a full disk, a cache folder that can't be written) used to count as "any other error". The judge runs after the sandbox is gone and before `verdict.json` is written, so that throw lost the run's verdict, and the pool then stopped every other run. It was an environment problem, not a bug. Now `createJudge` turns an operating-system error (a Node error with a code such as `ENOSPC`) into `skipped`, with `the judge failed: …`. The call is still counted against the judge's limit. Bugs and the secret guard (`INTERNAL`, when an answer holds a key's value) still throw.

## Changes in Phase 3: defusing the fence

Fencing alone didn't hold. If the agent printed `</run>`, the prompt appeared to close the fence early, so the text after it looked like it came from Shakedown. The test only checked that the real closing tag came last, which was still true with the injected tag in place. The judge now passes its task prompt and run text through `fenceSafe` (`core/src/fence.ts`), which turns the prompts' own tag names into `&lt;run` and similar inside untrusted text. The test now checks that exactly one `</run>` exists. The classifier uses the same helper ([ADR 0038](0038-failure-classifier.md)).
