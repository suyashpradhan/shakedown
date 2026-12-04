# 0021. The OpenCode adapter: prompt on stdin, nothing but the model provider, events into steps

- Status: accepted
- Date: 2026-12-03

## Context

The run environment ([ADR 0020](0020-run-environment.md)) can run any command in the sandbox. Step 1.7 runs OpenCode 1.19.6 there and turns what it does into `TrajectoryStep`s, the agent-neutral format that checks, analysis and the dashboard read.

We ran OpenCode for real before designing anything: three runs with Claude Haiku 5.5 through the recording proxy (about $0.002 each), probes in the sandbox, and a read of the `run` command in OpenCode's bundled code. What we found:

1. **`opencode run --format json`** prints one JSON event per line: `step_start`, `text`, `reasoning` (only with `--thinking`), `tool_use`, `step_finish` (tokens and cost) and `error`. A tool call is printed once, when it completes or fails, never while it runs.
2. **Without `--auto`, every permission request is rejected.** The agent can't run a command or write a file, and the run is useless.
3. **It reaches more than the model provider.** Each run fetched `models.opencode.ai` (its model catalogue), installed `@opencode-ai/plugin` from `registry.npmjs.org` into its config folder, and asked a second "small" model (Gemini, not the one we chose) to write a session title.
4. **It asks for 32,000 output tokens per call.** Providers reserve credit for the whole cap first. With a key that had a small remaining limit, the first run failed with a 402 before the model wrote anything. Capped at 4,096, the same run succeeded.
5. **A prompt passed as an argument reaches the model in double quotes.** `run` joins its arguments and wraps any argument containing a space in `"…"`, escaping inner quotes. When stdin isn't a terminal, it reads the message from stdin unchanged.
6. **On a 5xx it retries** with backoff, about a minute in all. A proxy refusal (403 on CONNECT) fails within seconds.

## Decision

**The command.** `opencode run --format json --auto --title shakedown --model <provider>/<id>`. The prompt goes on stdin, so the model sees the task's exact text. `exec` gained an `input` option (`docker exec --interactive`) for this.

- `--auto` because the sandbox is the security boundary, not OpenCode's permission prompts.
- `--title` because a fixed title removes the extra call to a model nobody chose.
- `OPENCODE_EXPERIMENTAL_OUTPUT_TOKEN_MAX`, 8,192 by default, set per run.

**The image contacts only the model provider.** It sets `OPENCODE_DISABLE_MODELS_FETCH=1` (OpenCode then uses the catalogue it ships with, and still computes costs) and `OPENCODE_DISABLE_DEFAULT_PLUGINS=1`. It also has `@opencode-ai/plugin@1.19.6` preinstalled in `~/.config/opencode`, which we confirmed stops the npm request. Together with `--title`, a run's recording holds the model provider's requests and the agent's own, nothing else. That makes the recording a clean record of what the agent did.

**Events become steps:**

| OpenCode event | Step |
|---|---|
| `text` | `message` (assistant); empty text is skipped |
| `reasoning` | `reasoning` |
| `tool_use`, `bash`, completed | `shell`, with the exit code when OpenCode knows it |
| `tool_use`, `write` or `edit`, completed | `file_edit`: `create` when `write` reports the file didn't exist, otherwise `modify`; paths relative to `/workspace` |
| any other `tool_use`, or a failed one | `tool_call` then `tool_result` (`isError` when it failed) |
| `step_finish` | `usage`: input counts cached tokens too; output includes reasoning |
| `error` | `error` (source `agent`): name, status code and message only, not the response headers and body |
| `step_start` | skipped |

The trajectory starts with the prompt as a `user` message. Tool output is kept as a 4 KB preview, cut at a character boundary. The raw events are kept whole, as OpenCode printed them.

A line that isn't JSON, or an event we can't read, is counted in `unrecognized`, not fatal: a new OpenCode release that adds an event shouldn't fail a run.

**Exit reasons:**

- `timeout`: the time limit stopped it.
- `infra_error`: OpenCode reported an error, or exited non-zero without one. Its errors are all about reaching the model: refused, out of credit, unavailable. Either way the run says nothing about the docs.
- `completed`: otherwise, whatever the agent achieved. Checks (step 1.8) judge that.

## Alternatives considered

- **Pass the prompt as an argument.** Simpler, but the model sees a different prompt, in quotes. We found this only by reading the recorded request body.
- **Run `opencode serve` and use its HTTP API.** It offers richer events and an abort, but means a server in the sandbox, a client in the runner and more to keep in step with OpenCode's releases. `run` covers what Phase 1 needs.
- **Let OpenCode fetch its catalogue and plugin.** That needs two more allowed hosts per run, plus a recording that mixes OpenCode's own traffic with the agent's.

## Consequences

- Tests cover three levels:
  - Unit tests parse real captured events (account ids and cookies scrubbed).
  - An offline integration test runs the real OpenCode in the sandbox against a provider address that doesn't exist. It checks the exact prompt, the model, the output cap, and that the provider was the only host contacted. It takes about a minute, because OpenCode retries the 502.
  - A live test against a real model is off by default (`SHAKEDOWN_LIVE_TESTS=1`): it costs about $0.002 and needs a key that CI doesn't have.
- **Output is still buffered**, not streamed. The run's events arrive when OpenCode exits. Live progress and a step limit come with the orchestrator (step 1.10). OpenCode has an agent setting, `steps`, that forces a text-only answer after N iterations; that's the likely mechanism.
- With the catalogue fetch off, a model missing from OpenCode's bundled catalogue may fail. Newer models need a newer OpenCode, which is a deliberate version bump anyway.
- The output cap applies to each call. A task that needs a very large file written in one call may hit it; 8,192 tokens is about 30 KB of code.
- Upgrading OpenCode means re-checking the event shapes (the fixtures), the quoting behaviour and the plugin version, which must match. Image tests check the plugin version against `OPENCODE_VERSION`.
