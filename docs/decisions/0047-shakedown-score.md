# 0047. The Shakedown Score

- Status: accepted
- Date: 2026-12-05

## Context

The spec asks for a "Shakedown Score": 0 to 100, computed in code from pass rates and efficiency, with a formula that can be explained in one sentence. It's the headline number in `check`'s summary and, later, the report.

What the analysis already knows per run (`RunSummary`, ADR 0037):
- `status`: pass, fail, incomplete or error.
- `http.failedBeforeFirstHit`: failed or blocked requests before the first one an `httpRequestMade` check accepts. It's null when the task has no such check.
- `http.failed` and `http.blocked`: every failed request, and those the sandbox blocked (Shakedown's network rule, not the product's answer).
- Per failed run, a classification (ADR 0038), including `task_defect` (the test was wrong) and `environment` (Shakedown's sandbox was).

Candidate formulas were run on the five real checks saved so far (2026-12-05):

| Check | Plain pass rate per task | Guessed pass = ¾ | ¾, and blamed runs left out |
|---|---|---|---|
| esimadvice (Haiku) | 67 | 67 | 100 |
| EyeWall, 3 tasks (Haiku) | 100 | 97 | 97 |
| EyeWall, 8 tasks (Haiku) | 96 | 94 | 94 |
| Entur (Haiku) | 100 | 100 | 100 |
| Entur (gpt-4.1-nano, mistral-small) | 0 | 0 | 0 |

## Decision

**In one sentence: the average, across tasks, of how often agents passed, with a pass that needed wrong requests to the product first counting three quarters.**

In code (`shakedownScore` in `core/src/analyze/score.ts`):
- **Credit per run.** A pass is worth 1. A pass that guessed first is worth 0.75. Anything else is worth 0.
- **What counts as a guess.** A request the product answered with an error, or that got no answer. With an `httpRequestMade` check, only those before the first request it accepts: `failedBeforeFirstHit − blockedBeforeFirstHit > 0`. Without one, any such request in the run: `failed − blocked > 0`.
- **Blocked requests are never guesses.** They went to hosts the sandbox doesn't allow: a search engine, or the product's website when the task is about its API. Whether they're blocked is Shakedown's allowlist, not the product's answer. The run summary gains `blockedBeforeFirstHit` for this.
- **Per task, then across tasks.** A task's value is the mean credit of its runs. The score is the mean over tasks, × 100, rounded. Every task weighs the same, however many runs it has.
- **Left out:**
  - runs with an infrastructure error (as everywhere else);
  - failed runs classified `task_defect` or `environment`, because neither says anything about the docs.
- **Counted:** a failed run nothing classified (no classifier key, or the budget ran out). It counts against the score, and the output says how many.
- **Null** when no run counts.

The score is saved in `analysis.json` (`score`, optional so earlier analyses still parse), with:
- runs counted, passed and guessed;
- how many were left out, and why;
- unclassified failures;
- per-task and per-model values.

`shakedown analyze` and `check`'s summary print it first, then what was left out:

```
Shakedown Score 100/100 · 8 runs counted, 8 passed
  Left out: 4 blamed on the task
```

That's the real esimadvice check. Its four failures were all `strict_process_check` task defects.

## Alternatives considered

- **Plain pass rate.** Simple, but it ignores how hard the agent had to fight the docs. On the 3-task EyeWall check, one pass needed wrong requests to the API first, and a plain rate scores that check 100.
- **Count blocked requests as guesses.** That was the first version: `failedBeforeFirstHit` includes them. The branch review found that most "guessed" passes on the real checks were only searches and tries at the product's website: 4 of 9 on EyeWall, against 1 that had a wrong request to the API. That measured the agent's habits and Shakedown's allowlist, not the docs, and it contradicted the definition above. It moved EyeWall to 89 and 89, and Entur to 97.
- **Efficiency from steps, tokens or cost.** These depend mostly on the model and the agent, not on the docs. Wrong requests to the product before the right one are the efficiency signal the docs control.
- **Half credit for a guessed pass.** It punishes a pass more than the evidence warrants: the agent did find the right call. A quarter off is visible without swamping the pass rate. The value is one constant (`GUESSED_PASS_CREDIT`).
- **Average over runs, not tasks.** A task with more runs, or more surviving runs, would weigh more. Tasks are the unit a docs team reads.
- **Count blamed runs.** esimadvice would score 67 for a check whose only failures were the test's own fault. Leaving them out, and saying so on the next line, keeps the number about the docs without hiding anything.
- **A confidence interval as the score.** Honest about small samples, but it fails the one-sentence rule. The per-task counts are in the record, and experiments already report intervals for lift (ADR 0042).

## Consequences

- The score exists only once a check is analysed. `check --no-analyze` shows the pass rate and no score; `shakedown analyze` adds it later.
- A failure misclassified as `task_defect` or `environment` raises the score. The left-out line makes that visible, and `review` exists to check tasks before trusting a score.
- Without a classifier, every failure counts. The score is then at its most conservative, and says how many failures went unclassified.
- Analyses saved before `blockedBeforeFirstHit` existed count blocked requests as before. `shakedown analyze` again (classifications are cached) brings them up to date.
- One check's score is comparable to another's only with the same models. The per-model breakdown is there for that reason.
