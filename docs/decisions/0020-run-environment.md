# 0020. The run environment: two networks, hardened containers, three layers of cleanup

- Status: accepted
- Date: 2026-12-03

## Context

Each run needs the proxy ([ADR 0018](0018-recording-proxy.md)) and the sandbox ([ADR 0019](0019-sandbox-image.md)) wired together:

- the sandbox can reach nothing except the proxy;
- the real keys reach the proxy and nothing else;
- the workspace belongs to the agent's user;
- everything is removed afterwards, however the process ends.

We checked the behaviour below against real Docker first, with a probe run that went through the internet:

- Through the proxy, `example.com` returned 200 and `github.com` was refused (403). A connection that bypasses the proxy can't connect at all.
- **macOS's `tar` adds a `com.apple.provenance` extended attribute** to entries, and Docker refuses to extract it (`lsetxattr … operation not supported`).
- `docker cp --archive` from a tar stream keeps the archive's uid and gid. Without `--archive`, files become root's.
- The mitmproxy base image's entrypoint needs root (`usermod`, then `gosu`), so the proxy couldn't drop capabilities. Started directly as `mitmproxy`, it runs with none.

## Decision

**Networks.** Each run gets two networks, labelled and named after the run:

- `shakedown-<run>-internal` (`--internal`): the sandbox and the proxy, which has the alias `shakedown-proxy` there;
- `shakedown-<run>-egress`: the proxy only. It is not the shared default bridge, so no other container on the machine can reach the proxy and use its allowlist or keys.

**Containers.** Both run with `--cap-drop ALL` and `--security-opt no-new-privileges`:

- The **proxy** runs as `mitmproxy` with no entrypoint (a change to its Dockerfile), with 1 GB of memory and a limit of 256 processes.
- The **sandbox** runs as `node` under `--init`, with limits on memory, CPUs and processes (defaults 4 GB, 2 and 1024). It runs `sleep infinity` until it's told what to do: commands go through `docker exec`.

**Copying in: tar on stdin.** Three things go in, all through `docker cp -` with a tar archive written to the CLI's stdin:

- the proxy config, which holds the real keys (they never touch the host disk);
- the CA certificate, read from the proxy with `docker exec cat`;
- the workspace, with entries owned by uid 1000 and `--archive`.

The archives come from our own ~80-line ustar writer, not the system `tar`. That avoids macOS's extended attributes, gives the same output on every OS, and lets us set owners. Paths are checked (relative, no `..`), and symlinks in fixtures are refused. The test judges every archive with the system's own `tar`, which verifies the checksums.

**Order and readiness.** The steps run in this order:

1. Create the networks.
2. Create the proxy, copy the config in, and start it.
3. Wait for the proxy's ready line, which since 1.5 means its CA exists and its port answers. If the proxy exits instead, fail with the last log lines, scrubbed of key values.
4. Create the sandbox, copy in the CA and the workspace, and start it.

Before any of that, the runner refuses a real key in the sandbox's environment. That check catches a caller bug before anything exists.

**Commands.** `exec` wraps each command in coreutils `timeout --kill-after=5s` *inside* the container. Killing the `docker exec` client on the host would leave the process running in the sandbox. A host-side timeout 15 seconds longer is a backstop in case the engine hangs. A non-zero exit is a result, not an error.

**Cleanup, in three layers:**

1. **`close()`** removes both containers and both networks. Calling it again or concurrently is safe, and something already gone counts as removed. `withRunEnvironment` calls it in `finally`. A failed start-up calls it before rethrowing.
2. **`installSignalCleanup()`**: on SIGINT, SIGTERM or SIGHUP it closes every open environment, then exits with 128 + the signal number. A second signal exits at once, and cleanup gives up after 20 seconds.
3. **`sweepStaleResources()`**, meant for start-up, catches what no code can handle: SIGKILL, a crash, a power cut. Every resource carries `host` and `pid` labels. The sweep removes resources whose owner is on this machine and no longer running. It keeps resources of live processes (another `shakedown run` in a second terminal) and of other machines sharing the engine.

## Consequences

- The sandbox's only way out is the proxy, enforced by the network and not by environment variables. An integration test checks this directly: `curl --noproxy '*'` to a public IP fails with "couldn't connect".
- **Parallel runs are limited by Docker's address pools.** Each run uses two networks, and Docker's default pools allow a few dozen. The orchestrator (step 1.10) must cap concurrency well below that.
- A reused pid can make a dead run's leftovers look alive, so the sweep keeps them a while longer. That's harmless: it only delays cleanup.
- Command output is buffered, up to 16 MB. Streaming the agent's events comes with the OpenCode adapter in step 1.7.
- If a command itself exits with 124, it is reported as timed out.
- Every cleanup layer was tested by breaking it: no cleanup on a failed start, a signal handler that exits without closing, and a sweep that ignores whether the owner is alive. Each made its test fail. The signal tests run a real child process and send it SIGTERM and SIGINT.
