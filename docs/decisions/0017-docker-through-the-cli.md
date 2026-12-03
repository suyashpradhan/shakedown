# 0017. Talk to Docker through the `docker` CLI, not an API client library

- Status: accepted
- Date: 2026-12-03 (chosen by the project owner)

## Context

Shakedown needs Docker for doctor (step 1.3) and for the sandbox runner (step 1.6): creating networks and containers, running commands in them, streaming output, and removing everything by label. Users run Docker in different ways: Docker Desktop, Colima, OrbStack, Rancher Desktop, remote engines over SSH. The `docker` CLI picks the right engine through *contexts* (`docker context use …`) or `DOCKER_HOST`.

What we checked on the project owner's Mac (Docker Desktop 29.9.3):

- The active context is `desktop-linux`, with its socket at `~/.docker/run/docker.sock`. `/var/run/docker.sock` doesn't exist.
- `dockerode` 5.0.1 brings 56 packages (17 MB installed, including gRPC, protobufjs and ssh2). `@types/dockerode` is at 4.0.2, one major version behind.
- Its transport, `docker-modem` 5.0.7, reads `DOCKER_HOST` and otherwise tries `~/.docker/run/docker.sock`, then `/var/run/docker.sock`. It doesn't read Docker contexts, so Colima (`~/.colima/default/docker.sock`) or a remote context needs `DOCKER_HOST` set by hand.
- `docker version --format '{{json .}}'` returns client and server details as JSON in one call. When the engine is down it still prints the client half with `"Server": null`, exits 1, and explains why on stderr.

## Options

1. **Run the `docker` CLI** with `child_process.execFile`, parsing JSON output (`--format '{{json .}}'`).
2. **dockerode**, the Engine API client used by testcontainers.
3. **Call the Engine API over its socket** with `node:http`. No dependency, but we would re-implement socket discovery (contexts), stream demultiplexing for logs and exec, and error handling.

## Decision

Option 1, chosen by the project owner.

- `runDocker(args)` in `@shakedown-dev/runner` runs the CLI **without a shell** (`execFile`, arguments as an array), so no argument is ever interpreted. A test passes `a; echo pwned $(whoami)` and gets it back verbatim.
- It resolves with the exit code instead of throwing, because a non-zero exit is often an answer ("no such container"), not an error. It throws `DOCKER_UNAVAILABLE` only when the CLI is missing or hangs (30 s default timeout).
- JSON from the CLI is external input and goes through a zod schema. Only the fields we use are declared; the rest are dropped, so a newer Docker adding fields doesn't break us. `runner` therefore declares `zod` (the same pinned version as `schemas`).

## Consequences

- Shakedown talks to exactly the engine the user's own `docker` commands talk to, with no extra configuration.
- The `docker` CLI must be on PATH. Every common Docker distribution installs it, and doctor says so clearly when it's missing.
- Each call costs a process start (tens of milliseconds). Agent runs take minutes, so this doesn't matter; if a hot path ever appears, it can batch commands.
- We depend on the CLI's JSON output staying stable. It's a documented interface used by many tools, and the schema makes any change fail loudly in our tests.
- Tests run the real CLI against the real engine, so Docker must be running for `pnpm test`. GitHub's Ubuntu runners have it.
