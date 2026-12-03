# `shakedown` command reference

Every command, flag and exit code. A command appears under **Available** only once it works; the rest are listed under **Planned** so the direction is visible.

## Available

### Global options

| Option | Description |
|---|---|
| `-h, --help` | Show help and exit 0 |
| `-v, --version` | Print the Shakedown version and exit 0 |

Running `shakedown` with no arguments prints help and exits 0.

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
| `shakedown doctor` | Check Docker, images, keys, disk and network; each problem with a fix hint | 1 |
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
