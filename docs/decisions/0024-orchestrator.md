# 0024. The orchestrator and `shakedown run`: a small worker pool, stop early on spent budget or a refused key

- Status: accepted
- Date: 2026-12-03

## Context

Every piece of a run exists: the run environment (ADR 0020), the OpenCode adapter (0021), the checks engine (0022) and the run store (0023). Something has to put them together, for many runs:

- read task folders;
- expand them into runs;
- take each run from an empty sandbox to a saved verdict, in the right order;
- run several at once without exhausting Docker;
- stop when continuing is pointless or would cost money.

The plan also listed retries on infra errors, streamed events, a step limit and a per-run cost cap. This ADR says which of those are in and which wait, and why.

## Decision

**Tasks are folders with YAML manifests.** `task.yaml` holds the manifest, checks included; `prompt.md` holds the prompt; `fixtures/` holds the starting files ([tasks.md](../tasks.md)).

- YAML because people write these and comments matter. We use the `yaml` package (2.9.1, exact; no dependencies). It reports the line of a syntax error, and parses YAML 1.2, where `no` is a string, not `false`.
- The folder name must equal the id, so a task is found where its id says.
- The checks join `TaskManifestSchema` (`checks`, at least one, unique ids), with `hosts` for the API hosts the agent may call.
- A task's hash covers every file in its folder, so a run records exactly what it ran. Symlinks are refused, as they are when fixtures are copied in.

**Planning is a plain expansion:** task × agent × model × repeat, tasks outermost. The order is stable, so progress lines and results come out in the same order every time.

**A worker pool, default 2, at most 8.** N workers take the next planned run from a shared counter until none are left. This is the simplest way to cap concurrency without a dependency. Node is single-threaded, so `++next` can't race.

- 8 is the cap because each run creates two Docker networks, and Docker's default address pools hold a few dozen.
- 2 is the default because a laptop running two OpenCode sandboxes plus Docker Desktop is already busy.

**Each run, in order:**

1. Create the run folder with `meta.json` (via the run store, with the secret guard armed with every real key).
2. Start the run environment with the network policy:
   - the model provider's hosts (`llm`);
   - the task's docs, `llms.txt` and OpenAPI hosts plus its `hosts` (`target`);
   - the config's `allowHosts` (`other`);
   - every key as a placeholder.
3. Commit the fixtures to a bare git repo at `/home/node/.shakedown/baseline.git`, outside the workspace, so it isn't among the agent's files and the agent's own git commands don't touch it. (It's in the agent's home folder, so a determined agent could find it; that would spoil only the diff, not the verdict.)
4. Run the agent. Save its version, trajectory and raw output.
5. Copy the proxy's records **before** checks run, so a check that calls the API doesn't count as the agent's request.
6. Run the checks. Save the workspace diff (new files included; `node_modules/` excluded; cut at 1 MB).
7. Decide the verdict, close the environment (always, in `finally`), and finish the run: `verdict.json`, then `meta.json` with `endedAt`.

**What stops what:**

| Failure | Effect |
|---|---|
| A run's own failure: the sandbox died, the proxy didn't start, a copy failed, the proxy's recording couldn't be read (`SANDBOX_FAILED` etc.) | That run's verdict is `error` with "Infrastructure error: …"; the others continue |
| A container or network of the run couldn't be removed (`CLEANUP_FAILED`) | The run keeps its verdict and finishes; `shakedown run` prints a warning. The next start-up's sweep removes the leftovers |
| The model provider refused the key (401, 402, 403 in the agent's errors, on a run that ended in `infra_error`) | No new runs start: every one would fail the same way. Runs already going finish. `shakedown run` exits 3 |
| Total cost reached `budget.maxUsdTotal` | No new runs start. The summary says how many were skipped and why |
| Docker unavailable, an image build failed, or a bug (`INTERNAL`, which includes a secret guard refusal) | Every worker stops taking runs, the runs already going finish and clean up, then the error is thrown. That run is left without `endedAt`, which marks it as unfinished |

The last row matters for cleanup. With a plain `Promise.all`, the first rejection returns to the caller while the other workers keep starting runs in the background. A test checks that no run starts after the failure and no container is left.

**`shakedown run`** loads the config, the tasks and the keys, installs the Ctrl+C cleanup, and calls `runAll`.

- Progress lines go to stderr. Each finished run goes to stdout as one line (verdict, position, task, model, repeat, time, cost, run id), with its first reason when it didn't pass, followed by a summary.
- Exit codes:
  - 3 when nothing could be judged (every run was `error`) or the provider refused the key.
  - 1 when the pass rate is below `--min-pass-rate` (default 1).
  - 0 otherwise.
- The pass rate leaves `error` runs out: they measured nothing about the docs, and counting them would let a Docker hiccup fail a CI job as "tasks failed".
- Every dependency of the command (config loader, task loader, secrets, `runAll`, signal cleanup) comes through `CliDeps`, so the command's tests run without Docker.

## Changes after the Phase 1 review

The review of the whole branch found three ways one run could stop all the others, or stop them for the wrong reason:

- **A failed cleanup aborted the batch.** `close()` ran in `finally`, so its `CLEANUP_FAILED` escaped the run, skipped `verdict.json`, and the pool treated it as fatal. Now a leftover container or network is a warning event: the run keeps its verdict, and the sweep removes the leftovers next time.
- **The agent could crash the batch with an unusual HTTP method.** `http.jsonl` used the same method schema as task checks (`^[A-Z]+$`), mitmproxy keeps `M-SEARCH` as sent, and a line that failed the schema threw `INTERNAL`. Recorded methods now accept any HTTP token. Task checks stay strict, where `get` is a typo. And an unreadable recording is now that run's `SANDBOX_FAILED`, not a fatal error: the agent's traffic shapes it.
- **"Provider refused the key" could be a false alarm.** It was decided by finding `(401)`, `(402)` or `(403)` in any verdict reason, and failed checks quote command output and file contents. A script that printed "(403)" stopped the batch, and the CLI exited 3. Now only runs that ended in `infra_error` are looked at, whose reasons are the agent's own errors.

## Deferred, and why

- **Retries on infra errors.** Most infra errors we've seen are deterministic: no credits, a wrong model id, Docker stopped. Retrying those wastes time and, for a provider error after partial work, money. OpenCode already retries the provider's 5xx about six times. We'll add retries when real runs show transient failures that are worth it, with the attempt count recorded in `meta.json`.
- **Streaming events.** The adapter buffers OpenCode's output and parses it at the end. A live view of each step is Phase 4's terminal UI. For now a run prints when it starts and when it finishes.
- **The step limit (`maxSteps`).** OpenCode has an agent setting `steps` that might do this, but we haven't verified how it behaves (it forces a text-only answer rather than stopping). Enforcing it ourselves needs streamed events. Until then `timeoutSec` bounds a run, and `max_steps` never occurs as an exit reason.
  - **Done in [ADR 0046](0046-step-and-spend-limits-per-run.md):** events are streamed, and a run stops after `maxSteps` model calls.
- **`budget.maxUsdPerRun`.** OpenCode reports cost per model call, but we only read it when the run ends, so a run can't be stopped at its cap yet. The output-token cap (8192 per call, ADR 0021) and the timeout bound what one run can spend. The total budget is enforced between runs.
  - **Done in [ADR 0046](0046-step-and-spend-limits-per-run.md):** a run stops when its cost reaches the limit.
- **Logging (pino).** Nothing in Phase 1 needs structured logs: progress goes to the terminal, and everything about a run goes into its folder.

## Alternatives considered

- **`p-limit` or a queue library for concurrency.** It does the same as the ten-line pool, plus a dependency.
- **One process or container per run.** Better isolation from a crash, but the runs are already isolated in Docker; the orchestrator only waits on them.
- **JSON or TypeScript task files.** JSON has no comments. TypeScript would run code from a task folder, and Phase 2 generates tasks, so a task must be data.

## Consequences

- `shakedown run` works end to end. The full path is tested against real Docker with a scripted agent, offline, in about 13 seconds, so it runs in CI without a model key.
- A run that crashed Shakedown is visible: its folder has `meta.json` without `endedAt` and no verdict.
- With concurrency above 1, the budget can overshoot by up to (concurrency − 1) runs: runs already going finish after the budget is reached.
- Exit code 3 for "provider refused" means a CI job with an empty account fails as an environment problem, not as failed tasks, which is what someone reading the CI log needs.
