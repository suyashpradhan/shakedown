# 0035. Generated tasks are reviewed one by one, with the solution that proved them

- Status: accepted
- Date: 2026-12-04
- Builds on: [0030](0030-task-generator.md) (task generator), [0031](0031-proving-generated-tasks.md) (proving tasks), [0033](0033-calibration.md) (the labelling prompt)

## Context

The spec's Phase 2 includes a "task review flow", and describes `generate` as producing tasks "for review/editing". Proving a task (ADR 0031) shows that its checks *can* be passed. It doesn't show that the task is worth running:

- Is it something a developer would really ask?
- Do its checks test what the prompt asks: not more (a format the prompt never mentions), not less (a check any program passes)?
- Does it hinge on something the docs teach, or could any model do it from memory?

Only a person can answer those well. Before this step, they had the task files and a hint to read them. The best evidence, the reference solution that passed, was stored apart from the task (so agents never see it) under `.shakedown/generated/<id>/attempt-<n>/solutions/`, and nobody would think to look there.

## Decision

**`shakedown review [generationId]`** walks through the accepted tasks of a generation, the newest by default, one at a time (`core/src/generate/review.ts`). For each it prints, on one screen:

- the title, difficulty and folder;
- the prompt, exactly as the agent gets it;
- each check, with its description and what it actually tests (`$ node index.js → stdout matches /…/`, `a GET to api.example.com with path matching /…/, status 200`);
- the rubric, if any;
- why the docs are needed (from the generation record), the docs pages the task relies on, and the hosts the agent may call;
- the reference solution that passed: its files (each cut at 4,000 characters) and commands, with the run that proved it and whether it took a repair. When a task was repaired, the solution comes from the latest attempt that ran it, which is the one that passed.

The reviewer answers keep (`k`), delete (`d`), skip (`s`) or quit (`q`), then an optional note. **Delete removes the task's folder.** To fix a task instead, the reviewer edits its files; the folder path is printed for that.

**The record.** Decisions go to `review.json` beside `generation.json`, written after every task, so quitting (or Ctrl+D, or Ctrl+C) loses nothing and the next `shakedown review` carries on with the undecided tasks. A skip records nothing. `--again` goes through decided tasks too.

**Deleting safely.** `review` deletes a folder only if it's named after the task and holds a `task.yaml`, and only for tasks the record marks `accepted`. A damaged or hand-edited record can't point `delete` at anything else. A generation id is reduced to its last path segment, so `review ../../x` can't reach a record outside `.shakedown/generated/`. Tasks whose folder is already gone are listed, not offered.

**It works for `check`'s tasks too**, because `check` records its generation in the same place. `generate`'s summary now ends with "Read the tasks before trusting a score: shakedown review, then shakedown run".

The input reuses the line prompt built for `shakedown label` (ADR 0033), so piped answers work the same way.

## Alternatives considered

- **Document the files and the hint as the review flow.** No new code, but the reference solution would stay where nobody looks, and nothing would record what was reviewed.
- **Defer to the dashboard's Tasks page (Phase 4).** The spec plans "edit-in-place later" there. A terminal flow is useful now, while people are running `generate`, and the dashboard can read the same `review.json`.
- **Review before tasks are written: `generate` asks about each one.** It would stop a long, unattended command to wait for a person, and break piping and CI. Reviewing afterwards works on any generation, now or later.
- **Edit in `$EDITOR` from inside the flow.** Spawning an editor adds terminal handling and platform cases for little gain; printing the folder path does the job.
- **Move deleted tasks to a trash folder.** The task can be regenerated, its record and proving runs stay, and the reviewer typed `d` for that task. A trash folder would be one more thing to explain and clean up.
- **Mark reviewed tasks inside `task.yaml`.** The task folder is copied into the sandbox, and review notes aren't the agent's business. The record belongs with the generation.

## Consequences

- A person now sees the task and the solution that proved it together. That's what lets them tell a task that tests the docs from one that tests the format of its own checks.
- `review.json` says which tasks a person looked at. Nothing enforces it yet: `run` and `check` don't require a review. A later summary or the dashboard can show reviewed and unreviewed tasks apart.
- Delete is permanent for the task folder. The generation record and the proving runs remain, so what was deleted, and why, can still be read.
- Edits a reviewer makes aren't re-proved: nothing runs the reference solution against an edited task yet. A changed check is only as right as the person who changed it, until re-proving is built.
