# 0072. Running without Docker Desktop: compatible engines yes, no sandbox no

- Status: accepted (built in step 7.5)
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

## As built (step 7.5)

Tested on macOS with Podman 6.2.1 (libkrun VM, 4 CPUs, 2 GB, 20 GB disk), with the `docker` CLI pointed at Podman's socket through `DOCKER_HOST`.

- **Running is the same.** Every runner, core and CLI test that starts real containers passes on Podman, including the sandbox forwarder to `host.docker.internal`, `--add-host host-gateway` on the proxy, and the reachability probe. No network flag needed changing.
- **Building differed, twice:**
  - Through the `docker` CLI, a build on Podman went through buildx, which started its own BuildKit container (`buildx_buildkit_default`). It keeps a second copy of every layer, filled a nearly full disk ("input/output error"), and later stalled past 5 minutes. **Fixed:** `ensureImage` asks `docker version` which engine it is, and on Podman builds with `DOCKER_BUILDKIT=0`, so Podman's own builder (Buildah, behind the classic build API) does the build.
  - With Docker Desktop also installed and signed in, the CLI passes Docker Desktop's Docker Hub login with the build, and Docker Hub refuses it from Podman ("incorrect username or password"). **Documented, with a hint:** the `IMAGE_BUILD_FAILED` hint names the exact `podman pull docker.io/…@sha256:…` for the base image, which uses Podman's own (anonymous) login. Following it was checked against Docker Hub. Not fixed in code: sending no login at all would need an empty `DOCKER_CONFIG`, which also holds the user's contexts, so Shakedown could end up talking to a different engine.
- **Load:** running the whole test suite in parallel on the default 2 GB machine timed out six tests (`docker image inspect` and `docker cp` taking over 30 s); all pass one file at a time. Getting started says how to give the machine more memory.
- **`doctor` names the engine** from `docker version`: Podman from its server components, OrbStack from its kernel version, Colima and Rancher Desktop from the context name, otherwise the platform name without its build number. Example: `engine 6.2.1 linux/arm64 (Podman 6.2.1)`.

Not done: Podman on Linux, and Colima, OrbStack and Rancher Desktop, which getting started lists as untested. The paid real check on Podman is the user's to run.
