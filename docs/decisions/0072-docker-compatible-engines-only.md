# 0072. Running without Docker Desktop: compatible engines yes, no sandbox no

- Status: proposed
- Date: 2026-12-07
- Builds on: [ADR 0017](0017-docker-through-the-cli.md) (Docker through the CLI), [ADR 0019](0019-sandbox-image.md) (the sandbox image)

## Context

Some people who want to check their docs don't have Docker: a company laptop that doesn't allow Docker Desktop's licence, a machine without admin rights, or someone who just wants to try it.

Docker isn't a convenience here. The agent under test is untrusted code following instructions from docs we don't control. The container and the proxy are what keep it from the user's files, keep keys out of its reach (ADR 0016), and record every request.

Shakedown runs the `docker` CLI found on `PATH` (ADR 0017), so any engine that provides a compatible CLI may already work: Colima and OrbStack do (getting started lists them). Podman provides a `docker` command through its compatibility package. It's untested.

## Options

1. **A "no sandbox" mode that runs the agent on the host.** It's easy to build, and it quietly breaks every safety promise: the agent could read `~/.ssh`, and the key swap needs the proxy anyway.
2. **Support more Docker-compatible engines,** tested and documented: Podman, Colima, Rancher Desktop.
3. **A hosted runner.** Shakedown runs the sandbox in the cloud; the user needs only a browser or the CLI. It removes the requirement completely, but it's a service to run and pay for, and the user's API keys would have to reach our servers, which in-house teams may not accept.
4. **A docs-only mode.** Read the docs and flag likely problems without running agents. It's cheap and useful, but it isn't the product: Shakedown's claim is "agents actually failed here, and this fix made them pass".

## Decision

Option 2 now. Option 3 is a later phase with its own ADRs. Options 1 and 4 are rejected for now.

- **Podman gets a test run** of `doctor` and one real check on macOS and Linux. Anything that differs (network flags, `host-gateway`, image builds) is fixed or documented.
- **`doctor` names the engine** it found ("Docker Desktop", "OrbStack", "Podman", …), so a bug report says what was used.
- **Getting started lists the tested engines** and says why there's no Docker-free mode, in one sentence.

## Consequences

- People without Docker Desktop have free, tested options, and the sandbox promise stays true everywhere Shakedown runs.
- Someone who can't run any container engine can't use Shakedown until the hosted runner exists. That's a real gap, and the docs say so instead of hiding it.
- Each engine added is one more to test on releases. The pack test (ADR 0064) runs on Docker only; others are checked by hand before a release that touches the runner.
