# `shakedown` command reference

Every command, flag and exit code. A command appears under **Available** only once it works; the rest are listed under **Planned** so the direction is visible.

## Available

### Global options

| Option | Description |
|---|---|
| `-h, --help` | Show help and exit 0 |
| `-v, --version` | Print the Shakedown version and exit 0 |

Running `shakedown` with no arguments prints help and exits 0.

### `shakedown doctor`

Checks that this machine and project can run Shakedown, and prints a fix for each problem. Run it first, and again whenever something fails for reasons that look environmental.

| Option | Description |
|---|---|
| `-c, --config <path>` | Config file to use. Default: `shakedown.config.ts` (or `.mts`, `.js`, `.mjs`) in the current folder |

It checks, in order:

1. **Node.js** is 22.18 or newer.
2. **Docker**: the `docker` CLI is on PATH and reaches its engine (whichever context is active, or `DOCKER_HOST`), and the engine runs Linux containers.
3. **Images**: the recording proxy and the sandbox (with its OpenCode version) are built, one line each. A missing image is a warning (`!`), not a failure: it's built before the first run.
4. **Config**: the file loads and is valid. See [configuration.md](configuration.md).
5. **Keys**: every variable the config needs is set, and none is a live key. Doctor prints the variable's name and where it was found (shell or `.env`), never its value.

```
$ shakedown doctor
✓ Node.js 22.23.1
✓ Docker 29.9.3, context desktop-linux, engine 29.9.3 linux/arm64
✓ Proxy image shakedown-proxy:a56c00ce01a8
✓ Sandbox image shakedown-sandbox:8d98aa459a35 (OpenCode 1.19.6)
✓ Config shakedown.config.ts: 1 model, 1 agent, 3 repeats
✗ OPENROUTER_API_KEY is not set
    hint: Add it to .env next to shakedown.config.ts (see .env.example), or export it in your shell.
✓ STRIPE_SECRET_KEY is set (from .env), scoped to api.stripe.com

1 problem found. Fix it and run `shakedown doctor` again.
```

Every check runs even after one fails, so you see all problems at once. If Docker is unreachable, the image checks are skipped (`-`); if the config doesn't load, the key checks are. Warnings (`!`) don't affect the exit code. The exit code is 0 when everything passes; otherwise it's the code of the most serious failure, so Docker or keys (3) outrank a config problem (2).

Colors are used only when stdout is a terminal; `NO_COLOR=1` turns them off.

More checks join as features land, such as disk space.

### Errors

Usage mistakes print a one-line error and a hint to stderr, then exit 2:

```
$ shakedown --hepl
error: unknown option '--hepl'
(Did you mean --help?)
(run `shakedown --help` for usage)
```

```
$ shakedown frobnicate
error: unknown command 'frobnicate'
(run `shakedown --help` for usage)
```

Shakedown's own errors print a stable code, the message and, when there is one, a hint. The code says what kind of failure it is, and that decides the exit code ([ADR 0014](decisions/0014-typed-errors.md)):

```
error [INVALID_TASK]: tasks/current-temperature/task.yaml is invalid:
✖ Invalid input: expected number, received string
  → at timeoutSec
hint: See the task format in docs/report-format.md.
```

| Code | Category | Exit code | Meaning |
|---|---|---|---|
| `INVALID_ARGUMENT` | usage | 2 | A command-line value is out of range or malformed |
| `CONFIG_NOT_FOUND` | config | 2 | No `shakedown.config.ts` in the current folder, or the `--config` path doesn't exist |
| `INVALID_CONFIG` | config | 2 | The config file failed to load or validate, or there is more than one |
| `INVALID_TASK` | config | 2 | A task file failed validation |
| `MISSING_SECRET` | environment | 3 | A key the config needs isn't set in the environment or `.env` |
| `LIVE_KEY_REFUSED` | environment | 3 | A key is a live (production) key; use a test-mode key |
| `DOCKER_UNAVAILABLE` | environment | 3 | Docker isn't installed, isn't running, or can't be reached |
| `IMAGE_BUILD_FAILED` | environment | 3 | Building one of Shakedown's Docker images failed (usually the network) |
| `SANDBOX_FAILED` | environment | 3 | A run's proxy or sandbox couldn't be started, or the sandbox went away mid-run |
| `CLEANUP_FAILED` | environment | 3 | A run's containers or networks couldn't be removed; the next run sweeps them |
| `RUN_UNREADABLE` | environment | 3 | A run folder's file is missing, damaged, or written by a newer Shakedown |
| `INTERNAL` | internal | 70 | Shakedown detected a state that should be impossible: a bug |

Codes are stable once released; new ones are added as features need them. `shakedown doctor` reports them as failed checks; `shakedown run` (later in Phase 1) will stop on them.

## Exit codes

Scripts and CI can rely on these. Adding a code is allowed; changing what an existing code means is a breaking change ([ADR 0008](decisions/0008-cli-parsing-and-exit-codes.md)).

| Code | Meaning | Typical cause |
|---|---|---|
| 0 | Success | Everything ran and met the threshold; also `--help` and `--version` |
| 1 | Tasks failed | Runs completed, but the pass rate is below the configured threshold |
| 2 | Usage or config error | Unknown command or option, missing argument, invalid `shakedown.config.ts` |
| 3 | Environment error | Docker not running, image missing, required API key not set |
| 70 | Internal error | A bug in Shakedown. The error and stack trace go to stderr with a link to report it |

## Output conventions

- Results go to stdout; errors and diagnostics go to stderr, so `shakedown … | other-tool` only pipes results.
- No colors when output isn't a terminal or when `NO_COLOR` is set (from Phase 1, when colors are introduced).
- `--json` will print machine-readable output for every command that produces results (Phase 4).

## Planned

| Command | Purpose | Phase |
|---|---|---|
| `shakedown run [--task path]` | Run tasks from the config or a task folder | 1 |
| `shakedown runs` | List and inspect past runs | 1 |
| `shakedown generate <url>` | Generate tasks into `.shakedown/tasks/` for review | 2 |
| `shakedown check <url>` | Generate → run → analyze → fix → verify → summary. Flags: `--tasks N`, `--repeats N`, `--models a,b`, `--budget $`, `--no-verify`, `--json` | 2–3 |
| `shakedown init` | Interactive setup; writes `shakedown.config.ts` | 2 |
| `shakedown analyze [runId]` | Findings for completed runs | 3 |
| `shakedown fix [findingId]` | Generate fixes | 3 |
| `shakedown verify [fixId]` | Run an experiment for a fix | 3 |
| `shakedown view` | Open the local dashboard | 4 |
| `shakedown share [reportId]` | Redact, preview, confirm, upload, print link | 5 |
| `shakedown export --format hurdle` | Export tasks to another benchmark format | 7 |

Ctrl+C during any running command will stop gracefully, remove containers and keep partial results.
