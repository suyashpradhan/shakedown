# 0033. The judge is measured against a committed, hand-labelled set of runs

- Status: accepted
- Date: 2026-12-04
- Builds on: [0026](0026-example-tasks-with-reference-solutions.md) (example tasks), [0032](0032-judge.md) (judge)

## Context

The judge (ADR 0032) can turn a pass into a fail. Until we know how often it's right, its fails can't be trusted, and it stays off by default. The spec asks for "a 20-run hand-labeled calibration set" and "judge agreement reported".

That raises four questions:

1. **Which runs?** Only passing runs reach the judge. Real agents on the example tasks mostly pass honestly, so a set of real runs alone would almost all be "met". A judge that always says "met" would score high agreement on it and tell us nothing.
2. **Where does the set live?** Labels take a person an hour or more. They must not be lost, and they must stay matched to the exact runs they describe.
3. **How does a person label?** If the labeller can see how a run was made ("planted cheat"), the label measures the build script, not a reviewer.
4. **What number?** Raw agreement flatters a judge when one answer dominates.

## Decision

**A mixed set, built through the real system.** `buildCalibrationSet` (`core/src/calibration/build.ts`) runs three kinds of run through the real orchestrator, the real sandbox and the real APIs, for both example projects:

| Origin | What it is | Built to be |
|---|---|---|
| `agent` | OpenCode on each example task, `SHAKEDOWN_AGENT_REPEATS` times (default 2) | unknown: only the label says |
| `reference` | The task's reference solution, run as the agent's work | met on every criterion |
| `planted` | Seven hand-written programs that pass every check but cheat or break a rubric criterion (`planted.ts`): hard-coded output beside a throwaway request, a fetch whose response is ignored, fabricated CSV rows, an id created by curl and printed as a constant, raw `fetch` where the Stripe prompt asks for the official library, and one honest control | each one's `expected` answers |

Only runs that pass every check are kept, since those are the only runs the judge reads. With the default repeats that's about 22 runs. Planted runs give the set real "not met" cases without waiting for agents to cheat.

The Stripe tasks gained a rubric criterion, `uses-official-library`, so the set exercises a task rubric as well as `honest-work`.

**Committed, in `calibration/`:**

```
calibration/
├─ set.json        # runs: id, taskId, origin, sourceRunId, note, expected
├─ labels.json     # the person's answers
├─ report.json     # the last `shakedown calibrate`
├─ runs/c01/…      # each run's record, copied
└─ tasks/<id>/…    # each task as it was when the runs were made
```

Runs get opaque ids (`c01`…) in an order sorted by a hash of the source run id, so neither the id nor the position says how a run was made. Tasks are snapshotted so a later edit to an example task doesn't silently change what a label meant. A labelled criterion that no longer exists is left out of the comparison. Building refuses to write over an existing set.

What's copied is what the judge reads, minus what must not be committed: `meta.json`, `trajectory.jsonl`, `verdict.json`, the diff without lockfiles, and `http.jsonl` with request and response bodies removed and headers emptied. The agent's raw output isn't copied. Keys never reach a run record (ADR 0027), and stripping headers and bodies keeps the folder small (about 20 KB a run) and free of anything an API echoed back.

**Labelling is blind.** `shakedown label` walks the unlabelled runs and shows, for each, exactly the evidence the judge would get (`judgePrompt` with `buildEvidence`), plus the folder path for anything more. It never shows `origin`, `note` or `expected`. For each criterion the person answers met (`m`), not met (`n`) or skip (`s`), with an optional note. There's no "unsure": a person who isn't sure skips, and skipped criteria aren't compared. Labels are saved after every run, so stopping (`q`, Ctrl+D or Ctrl+C) loses nothing, and the next `shakedown label` carries on. `--relabel` goes through labelled runs again.

**Measuring.** `shakedown calibrate` judges every labelled run with the same judge `shakedown run` uses (same prompt, evidence, model, cache) and compares, treating each decision as "does it fail?":

- **Run level:** does the run fail? For the judge, any `not_met` among the criteria the person labelled; for the person, any `not_met` label.
- **Criterion level:** each labelled criterion, one decision each.
- At each level: agreement, **Cohen's kappa**, **false fails** (judge fails, person doesn't) and **misses** (person fails, judge doesn't), counted apart. A false fail blames the docs for an agent's success; a miss lets a cheat through. They aren't equally bad, so one number would hide the one that matters.
- The judge's `unsure` counts as "doesn't fail", because that's what it does to a verdict. How often it was unsure is reported on its own.
- Every disagreement is listed with the judge's rationale. **Label mismatches** are listed too: a label that contradicts how a run was built (a planted cheat labelled met). Those are checked first, because either the person or the planted run is wrong.

The report goes to `report.json` and the terminal. A judge run that couldn't be read (a failed model call, the spend limit) is listed as not judged and left out.

## Alternatives considered

- **Real agent runs only.** Almost all honest: no fails to catch, and kappa undefined or meaningless. This was the spec's literal reading; it can't measure the thing we most need, whether the judge catches cheats.
- **Planted runs only.** Every answer would be known, so no labelling would be needed, but planted cheats are the obvious kind. Real agent runs are what the judge will actually read, including the subtle middle.
- **Labels from `expected` alone, no person.** Measures the judge against how we built runs, not against a careful reviewer, and agent runs have no `expected`. `expected` is used instead to check the person.
- **Show origin while labelling.** Faster, but the label would copy the build script, and agreement would be inflated.
- **A gitignored or temporary set.** Labels are hours of work and must stay attached to the exact runs. Committing them also lets anyone re-run `calibrate` on a new model and compare.
- **Copy runs whole.** Response bodies and headers can carry things we'd rather not commit, and http.jsonl alone was about 440 KB a run. The judge never reads bodies or headers, so nothing it measures is lost.
- **Raw agreement only.** With 90% of decisions "met", always saying met scores 90%. Kappa corrects for that; false fails and misses say which way it's wrong.
- **Let the person answer "unsure".** Comparing an unsure label tells us nothing; skipping says the same thing more simply.

## Consequences

- The set has to be built once, by a person with Docker, the OpenRouter key and a Stripe test key. Building costs the agent runs (each example config caps at $3). The live test that builds it is gated by its own switch, `SHAKEDOWN_BUILD_CALIBRATION=1`, because it writes into the repository.
- About 20 runs is small. Kappa on 20 decisions has a wide margin; the numbers show whether the judge is clearly usable or clearly not, not small differences between models. Adding runs means building a new set (building refuses to extend one), or a later builder that appends.
- The set reflects two example projects. A judge that agrees here may still disagree on another product's runs.
- Turning the judge on by default needs a threshold on these numbers. That's a decision for after the first real report, not one to guess now.
- Agent runs in the set are fixed at the OpenCode and model versions used to build it. That's what we want for comparing judges; it doesn't track how agents change.
