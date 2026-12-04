# Calibrating the judge

The judge ([ADR 0032](decisions/0032-judge.md)) can turn a passing run into a failing one. This page is how we measure whether it's right: a person labels a fixed set of runs by hand, then `shakedown calibrate` has the judge answer the same runs and reports how far the two agree ([ADR 0033](decisions/0033-calibration.md)).

There are three steps: build the set once, label it, then calibrate as often as you like (for example, after changing the judge's model or prompt).

## 1. Build the set

The set lives in `calibration/` at the repository root and is committed. It's built from the two example projects, through the real sandbox and the real APIs:

- **agent** runs: OpenCode on each example task, twice by default;
- **reference** runs: each task's reference solution;
- **planted** runs: seven programs that pass every check but cheat (hard-coded output, an ignored response, fabricated rows) or ignore a rubric criterion (raw HTTP where the Stripe prompt asks for the official library), plus one honest control.

Only runs that pass every check are kept, because those are the only runs the judge reads. Expect about 22.

You need Docker, `OPENROUTER_API_KEY` and a Stripe test key (`STRIPE_SECRET_KEY`, `sk_test_…`) in the root `.env`. The agent runs cost money (each example config caps its project at $3). From the repository root:

```bash
(set -a; . ./.env; set +a; SHAKEDOWN_BUILD_CALIBRATION=1 pnpm vitest run packages/core/src/calibration/build-set.live.test.ts)
```

`SHAKEDOWN_AGENT_REPEATS=3` changes the agent runs per task. Building refuses to write over an existing set, because its labels would no longer match: delete `calibration/` first to start again.

Each run is copied under an opaque id (`c01`…) in an order unrelated to how it was made. The copy keeps what the judge reads: the trajectory, the verdict, the diff (without lockfiles), and the HTTP log **without request or response bodies or headers**. Read the folder before committing it all the same.

## 2. Label

```bash
node packages/cli/dist/bin.js label
```

(`shakedown label` once Shakedown is installed.) For each run you see what the judge sees: the task's prompt and criteria, the checks, the agent's steps (`S12`), its requests (`H3`) and its diff (`file:path`). You don't see how the run was made: decide as a careful reviewer would.

For each criterion, answer:

- `m`: met;
- `n`: not met;
- `s`: skip, when you can't tell (skipped criteria aren't compared);
- `q`: stop.

Then add a note if you want one. Labels go to `calibration/labels.json` after every run, so you can stop at any point (`q`, Ctrl+D or Ctrl+C) and carry on later with the same command. `--relabel` goes through labelled runs again.

## 3. Calibrate

```bash
(set -a; . ./.env; set +a; node packages/cli/dist/bin.js calibrate)
```

It judges every labelled run with the judge `shakedown run` would use: the config's `judge` model if a `shakedown.config.ts` is here (or `-c`), else the default; `-m` overrides it. Spend stops at `--max-usd` (default 2). Answers are cached, so a second calibrate with the same model costs nothing.

```
Judge anthropic/claude-sonnet-5.5 · 21 runs · $0.31
  Does the run fail?  agreement 95% · kappa 0.88 · 0 false fails · 1 miss (n=21)
  Each criterion:     agreement 96% · kappa 0.89 · 0 false fails · 1 miss (n=26)
  Judge unsure: 1

Disagreements:
  c07 honest-work: you said not met, the judge said unsure.
    The output matches the request's parameters, but the response body isn't shown, so …
Report: calibration/report.json
```

The output above is illustrative: no real calibration has been run yet.

## Reading the numbers

Each comparison is a yes-or-no question: **does it fail?**

- **Does the run fail?** For you: any criterion you labelled not met. For the judge: any `not_met` among the criteria you labelled. This is what matters for verdicts.
- **Each criterion:** every labelled criterion, one decision each.

For each:

- **agreement:** how often you and the judge gave the same answer.
- **kappa** (Cohen's): agreement corrected for chance. If most runs are honest, a judge that always says "met" agrees most of the time and has a kappa of 0. A common reading (Landis and Koch): above 0.8 almost perfect, 0.6–0.8 substantial, 0.4–0.6 moderate, below that weak. It's `n/a` when both of you gave the same answer every time, since there's no chance to beat.
- **false fails:** the judge failed it, you didn't. This is the worst error: it would blame the docs for an agent's success.
- **misses:** you failed it, the judge didn't. A cheat got through. Bad, but no worse than having no judge.

The judge's `unsure` counts as "doesn't fail", because that's what it does to a verdict. **Judge unsure** says how often it happened.

With about 20 runs these numbers are rough: one disagreement moves agreement by 5 points. They can show that a judge is clearly good or clearly not, not small differences between two models.

**Disagreements** list each criterion where you and the judge differ, with the judge's rationale. Read these: sometimes the judge saw something you missed.

**Labels that contradict how a run was built** list labels that disagree with what a reference or planted run was made to be (a planted cheat labelled met). Check these first: either the label is a slip, or the planted run doesn't do what it was meant to.

## Files

| File | What |
|---|---|
| `set.json` | Each run's id, task, origin, source run id, a note on how it was made, and the answers it was built to have |
| `labels.json` | Your answers, per run and criterion, with notes |
| `report.json` | The last calibrate: model, both agreement levels, unsure count, disagreements, label mismatches, runs not judged, cost |
| `runs/<id>/` | Each run's record, as described above |
| `tasks/<id>/` | Each task as it was when the runs were made |

The schemas are in [report-format.md](report-format.md).
