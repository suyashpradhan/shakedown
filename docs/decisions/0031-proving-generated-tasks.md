# 0031. A generated task is kept only if its own solution passes in the sandbox

- Status: accepted
- Date: 2026-12-04
- Builds on: [0026](0026-example-tasks-with-reference-solutions.md) (reference solutions), [0030](0030-task-generator.md) (task generator)

## Context

The task generator (ADR 0030) checks a model's task against rules in code: hosts named in the cited pages, configured keys only, a command check and an HTTP check, a valid manifest. Those rules prove a task is well-formed. They don't prove it can be passed. A regex that the real API's output never matches, a check on a status the endpoint doesn't return, a solution that forgets to make the request: each passes validation and fails every agent. The report would then blame the docs for a broken task.

ADR 0026 settled how to tell those apart for hand-written examples: a reference solution, run through the real pipeline by a scripted agent. Every generated task already comes with one. This step runs it.

`shakedown generate <url>` also needs somewhere to put the result, and has to work in a folder with no config file.

## Decision

**Every generated task's reference solution runs once in the sandbox before the task is kept.** `proveTasks` (`core/src/generate/prove.ts`) uses the same path an agent run uses:

1. Write the task folder (`task.yaml`, `prompt.md`) and load it back with the real `loadTask`. The YAML round trip is tested by use, not assumed.
2. Run it with the real orchestrator (`runAll`), in a real sandbox behind the recording proxy, with the task's own hosts and only the keys the task may use. The model provider's key isn't passed: a solution calls no model.
3. In place of OpenCode, a scripted agent writes the solution's files and runs its `commands` in order, stopping at the first that fails, as an agent's session would. A file path goes to the shell as a positional argument, never as script text.
4. The real checks judge the result, using the requests the proxy recorded while the "agent" worked.

Each task runs once, whatever the config's models and repeats. The runs are saved in the generation's folder, not the project's `runs/`, so they never mix with agent results.

**The solution says how to run the program.** Requests count for `httpRequestMade` only while the agent works, before the checks run. So `solution.setup` (install commands only) became `solution.commands`: install, then run the program once. The prompt says why, and validation requires at least one command.

**One repair from the sandbox's evidence.** When a solution fails its own checks, `repairTask` sends the model the same pages and its earlier answer, plus what happened: the failed checks with their evidence, and the last 1,500 characters of each command's output (8,000 characters in all). The model can fix the task, the checks or the solution. The repaired task is validated like a new one, keeps its id, and runs in the sandbox again. If it fails again, it's rejected. A run the sandbox couldn't judge (`error` verdict) isn't repaired: it says nothing about the task.

**Where things go.**

```
<tasksDir>/<id>/                           accepted tasks: task.yaml, prompt.md
<outDir>/generated/<generationId>/
  generation.json                          what happened to every idea, and why
  pages.json                               the page map the tasks were written from
  attempt-<n>/tasks/<id>/                  each version of each task that was run
  attempt-<n>/solutions/<id>.json          its reference solution
  runs/<runId>/                            the sandbox runs of the reference solutions
<outDir>/cache/llm/                        cached model answers (ADR 0028)
```

- **Accepted tasks go to the config's `tasksDir`** (default `tasks/`; `--tasks-dir` overrides it). `shakedown run` then uses them, and people review and commit them next to hand-written ones. The plan said `.shakedown/tasks/`, but that folder is git-ignored. Tasks are worth committing; runs aren't.
- A generated id never takes the name of a task already in `tasksDir`: it gets a `-2` suffix instead. A folder that appears while generation runs is never overwritten: the task is reported as "not written".
- Solutions stay in the generation folder, so the agent never sees them (ADR 0026). They're stored as one JSON file per task, so model-chosen paths never become paths on the host.
- `task.yaml` starts with a comment saying it was generated and should be read before trusting a score.

**`generation.json`** (`GenerationSchema`) lists every idea:
- `accepted`, with its folder;
- `rejected` at `generate` (broke a rule twice);
- `rejected` at `prove` (its solution failed, even after a repair, or couldn't run).

Each entry carries the reasons, the run ids, whether it was repaired, its docs pages and `whyDocsNeeded`. The cost is the model spend; sandbox runs cost nothing.

**No config needed.** `loadConfigOrDefaults` uses the config file if there is one. Otherwise it uses the defaults as if an empty config sat in the current folder: `tasks/`, `.shakedown/`, no keys, `.env` read from here. `shakedown check <url>` (2.7) will use it too.

**Order of failure.** `generate` checks Docker before the first model call, so a stopped Docker costs nothing. The model spend limit is `--max-usd` (default $2). If it runs out during repairs, tasks that already passed are still written.

## Alternatives considered

- **No sandbox step; trust validation.** Validation can't see a regex that real output never matches. Every such task fails every agent and is blamed on the docs, which is the worst possible error for this tool.
- **Run the solution on the host, outside Docker.** Faster, but it's model-written code that installs packages and makes network calls. It only runs where agents run.
- **Run the command checks instead of a scripted agent.** It would skip writing files and the recorded-request window. Then `httpRequestMade` checks would see the checks' own traffic, which the orchestrator deliberately ignores. The proof has to go through what an agent goes through.
- **Drop failing tasks without a repair.** Cheaper, but the evidence (a check's expected pattern against the program's actual output) is exactly what the model needs to fix the task. One repair costs one call and one sandbox run.
- **Repair until it passes.** Each round costs money, and a task that fails twice usually rests on a wrong idea, not a typo.
- **Write accepted tasks to `.shakedown/tasks/`.** See above: `.shakedown/` isn't committed, and `run` wouldn't find them.

## Consequences

- A generated task in `tasks/` has been passed at least once by a scripted agent through the real proxy and checks, against the real API. A failure in a later agent run is about the agent or the docs, not a broken task.
- It can still be a poor task: too easy, passable from memory, or unfair in a way one passing solution doesn't reveal. Live values can also flake. Calibration (2.6) and Phase 3's metrics address quality; people should read generated tasks before trusting scores.
- The solution's command output is sent to the model in a repair. That output contains the API's responses: product data, never real keys, since the sandbox only has placeholders.
- `generate` needs Docker and takes minutes: one sandbox run per task, plus one per repair.
- A run's agent is recorded as `opencode`, version `reference-solution`, since `RunMeta` only knows agents users can configure. The version marks it.
