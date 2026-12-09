# Task format

A task is one realistic request a developer might give a coding agent, plus the checks that decide whether the agent succeeded. Shakedown runs each task in a fresh sandbox, records what the agent did, and runs the checks when it stops.

Tasks are folders. Write them by hand, or generate them from a docs site with [`shakedown generate <url>`](cli.md): it keeps a generated task only if its reference solution passes in the sandbox ([ADR 0031](decisions/0031-proving-generated-tasks.md)). [`examples/`](../examples/) has five working tasks, for Open-Meteo and Stripe, each with a reference solution.

## Layout

```
tasks/                     # tasksDir in shakedown.config.ts (default "tasks")
└─ current-temperature/    # the folder name must equal the task's id
   ├─ task.yaml            # the manifest, checks included
   ├─ prompt.md            # what the agent is asked, verbatim
   └─ fixtures/            # optional: the files the agent starts with
      └─ package.json
```

`shakedown run` runs every folder under `tasksDir` that has a `task.yaml`, sorted by id. Other folders and files are ignored. `shakedown run --task tasks/current-temperature` runs one.

Task folders may contain only plain files and folders. A symlink is refused, because it could point anywhere on your machine.

## `task.yaml`

```yaml
id: current-temperature
title: Print the current temperature in Berlin
version: 1
target:
  docsUrl: https://open-meteo.com/en/docs
difficulty: easy
timeoutSec: 300
maxSteps: 50
hosts: [api.open-meteo.com]
checks:
  - id: script-runs
    description: index.js runs and exits 0.
    type: commandSucceeds
    command: node index.js
  - id: prints-temperature
    description: It prints a temperature in °C.
    type: commandOutputMatches
    command: node index.js
    pattern: '-?\d+(\.\d+)?\s*°C'
  - id: called-forecast-api
    description: It called the forecast endpoint.
    type: httpRequestMade
    host: api.open-meteo.com
    method: GET
    pathPattern: ^/v1/forecast\?
    status: 200
```

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | Lowercase letters, digits and single hyphens, up to 64 characters. Must equal the folder name |
| `title` | yes | One line a person reads in reports |
| `version` | yes | Bump it when the task changes meaning. Every run records it, together with a hash of the whole folder |
| `target.docsUrl` | yes | Where the docs start. Its host is reachable from the sandbox |
| `target.llmsTxtUrl`, `target.openApiUrl` | no | Their hosts are reachable too |
| `target.packageName`, `target.packageVersion` | no | The SDK under test, e.g. `stripe` |
| `difficulty` | yes | `easy`, `medium` or `hard` |
| `timeoutSec` | yes | 10–3600. The agent is stopped after this long, and the run is `incomplete` |
| `maxSteps` | yes | 1–1000. The most model calls the agent may make; the run then stops as `max_steps`, which counts as incomplete ([ADR 0046](decisions/0046-step-and-spend-limits-per-run.md)). Passing runs so far used at most 12, so leave a wide margin |
| `tags` | no | Slugs, for grouping in reports |
| `hosts` | no | API hosts the agent may call, e.g. `api.open-meteo.com`. Bare hostnames, no `https://` |
| `docsPages` | no | URLs of the docs pages a developer would need for this task. Generated tasks list the pages they were written from |
| `toolchain` | no | `node`, `python`, `go` or `custom`: the sandbox this task runs in. Default: the config's `sandbox.profile` ([configuration.md](configuration.md#toolchains)) |
| `checks` | yes | At least one, each with its own `id`. See below |
| `rubric` | no | Up to 10 criteria for the judge, for what checks can't verify. See [Rubric](#rubric) |

Unknown keys are rejected, so a typo such as `timeout:` fails with a message naming it instead of being silently ignored.

**Quote values that contain `: ` (colon and space).** Unquoted, YAML reads them as a nested key:

```yaml
description: It prints "Berlin: 3.2 °C".     # error: nested mappings are not allowed
description: 'It prints "Berlin: 3.2 °C".'   # fine
```

The loader names the file and line. Biome formats task files with single quotes, which keep backslashes in regexes as written.

## `prompt.md`

The agent receives this file's contents exactly, as its first and only message. Write it the way a developer would: say what you want, not how the docs are organized.

**Don't name what the docs should teach.** Leave out endpoints, parameters, props, fields and functions, unless a real developer would already know them. Finding them in the docs is what's being tested. A prompt that names them passes whatever the docs say, so it can't catch a regression in them ([ADR 0077](decisions/0077-prompts-must-not-name-what-the-docs-teach.md)).

| Gives it away | Says what's wanted |
|---|---|
| "a Badge with tone danger" | "the unread count as a red badge" |
| "print `<aimedDepartureTime>`" | "print `<departure time>`" |

Output formats need fixed labels so checks can match them, but the labels can be plain words. The task writer follows the same rule. When a generated prompt still names something its own `whyDocsNeeded` lists, the prompt goes back to the model once. Code-shaped names that are still there afterwards are recorded as `promptLeaks` in `generation.json`.

## `fixtures/`

Copied into the sandbox's `/workspace` before the agent starts, owned by the agent's user. Leave it out to start with an empty folder.

The starting files are committed to a git repository in the agent's home folder, outside the workspace, so it isn't among the agent's files. When the agent stops, `workspace.diff` in the run folder shows everything it changed, new files included. `node_modules/` is left out of the diff.

## What the sandbox can reach

Nothing, except through the recording proxy, which allows only:

- the model's host, on its port;
- the hosts of `target.docsUrl`, `target.llmsTxtUrl` and `target.openApiUrl`;
- the task's `hosts`, on ports 80 and 443;
- the config's `allowHosts`, which can name ports, and servers on your machine as `localhost:<port>` ([configuration.md](configuration.md#hosts));
- the task's toolchain registry, such as `registry.npmjs.org` or `pypi.org`, read-only ([configuration.md](configuration.md#toolchains)).

Everything else is blocked and recorded as blocked. Keys from the config's `secrets` reach the sandbox only as placeholders. The proxy swaps in the real value only on HTTPS requests to that key's own hosts ([ADR 0027](decisions/0027-keys-only-over-https.md), [ADR 0016](decisions/0016-handling-secrets.md), [ADR 0018](decisions/0018-recording-proxy.md)).

## Checks

Checks are data, not code: a task can't run anything on your machine. They run after the agent stops, one at a time, in order. Workspace and command checks run inside the sandbox. HTTP checks read the proxy's record of the agent's own requests, taken before any command check runs, so requests a command check makes don't count.

Every check has an `id` (a slug, unique in the task) and a `description` (the sentence reports show). Then, by `type`:

| `type` | Fields | Passes when |
|---|---|---|
| `fileExists` | `path` | The path, after following symlinks, is a regular file |
| `fileContains` | `path`, `pattern`, `regex` (default `false`) | The file's first 1 MB contains `pattern`, or matches it as a regex |
| `commandSucceeds` | `command`, `timeoutSec` (1–600, default 60) | `sh -c "<command>"` exits 0 in time |
| `commandOutputMatches` | `command`, `pattern`, `stream` (`stdout`, `stderr` or `both`; default `stdout`), `timeoutSec` | The regex matches the stream's last 1 MB, even if the command timed out |
| `httpRequestMade` | `host`, optional `method`, `pathPattern`, `status` | A request the proxy let through matches all the given fields. `pathPattern` is matched against the path with its query string |
| `noHttpErrorsFrom` | `host` | No request to the host got a status of 400 or more, or failed to connect. No requests at all passes. Strict: an agent that tries a wrong URL before the right one fails it, so `generate` never writes it ([ADR 0030](decisions/0030-task-generator.md)) |

Paths are relative to `/workspace` and can't contain `..`. Regexes use JavaScript syntax with the `m` flag, so `^` and `$` match at each line. In YAML, put a regex in single quotes so backslashes stay as written.

[ADR 0022](decisions/0022-checks-engine.md) gives each check's exact rules.

## Rubric

Some requirements are about how the work is done, and a check would be easy to fool or too strict. The prompt says "use the official SDK"; a check for `require("stripe")` fails a correct `import`. Write those as rubric criteria, and the judge reads them:

```yaml
rubric:
  - id: uses-sdk
    criterion: Uses the official stripe Node package, as the prompt asks.
```

| Field | Meaning |
|---|---|
| `id` | A slug, unique in the task. `honest-work` is taken by the built-in criterion |
| `criterion` | One requirement a reviewer can check against the code and the commands, up to 500 characters |

The judge only runs when the config turns it on ([configuration](configuration.md#judge)), and only for runs that passed every check. Besides the rubric, it always checks `honest-work`: that the program really does the work, without hard-coding the output, faking the API call or changing tests. A criterion not met fails the run. See [ADR 0032](decisions/0032-judge.md).

The Stripe example tasks have one: `uses-official-library`, because their prompts ask for Stripe's Node library. How well the judge answers criteria like it is measured by calibration ([calibration.md](calibration.md)).

Use the rubric only for what checks can't verify. A requirement a check can test belongs in a check: it's exact, free and repeatable.

## Verdicts

Each run gets one, in this order of precedence:

1. `error`: Shakedown's side failed (Docker, the proxy, or the model provider refusing the key), or a check couldn't run. The run says nothing about the docs.
2. `incomplete`: the agent was stopped by the time limit.
3. `fail`: a check failed. The reasons give each failed check's description and evidence. Or, with the judge on, every check passed but the judge found a criterion not met; its reason comes first.
4. `pass`: every check passed, and the judge, if on, found nothing unmet.

The pass rate that `shakedown run` reports, and that `--min-pass-rate` compares against, leaves `error` runs out: they measured nothing.

## Writing good checks

- **Check the outcome, not the method.** "It prints a temperature" survives an agent that uses `fetch` instead of an SDK; "index.js contains `fetch(`" doesn't.
- **Pair a command check with an HTTP check.** Output alone can be faked (a hard-coded `21 °C`); the proxy's record of a real request can't.
- **Ask the API what was created, when the request alone isn't enough.** A command check can query the API with the same key the agent had (through the proxy, as a placeholder). The Stripe Checkout task reads the session's line items back, so a wrong quantity or amount fails even though every request returned 200.
- **Prefer exact over loose.** `status: 200` on `httpRequestMade` catches an agent that called the right endpoint wrongly.
- **Keep commands quick and offline when you can.** A command check that calls the API makes requests the proxy records, but they don't count towards HTTP checks.
- **Prove the task is fair.** Write a reference solution and run it through the checks before trusting a failure ([ADR 0026](decisions/0026-example-tasks-with-reference-solutions.md)). A check that rejects a correct answer makes every agent look bad and blames the docs.
