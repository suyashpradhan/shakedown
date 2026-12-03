# 0019. The sandbox image: Node, OpenCode, and trust in one CA only

- Status: accepted
- Date: 2026-12-03

## Context

The coding agent runs in a container on a network with no way out except the recording proxy ([ADR 0018](0018-recording-proxy.md)). The image has to:

- run OpenCode at a known version, so runs are reproducible and every run can record which agent version produced it;
- give the agent the tools it will naturally reach for;
- make HTTPS through the proxy work for every client: the proxy terminates TLS with its own CA, and a client that doesn't trust that CA fails;
- not turn a harness problem into a fake finding. If `node` scripts can't reach the network because of how we built the sandbox, the report would blame the product's docs.

We checked the facts below against the real artifacts, not memory: we installed `opencode-ai@1.19.6` in `node:22-slim`, read its binary, and ran each client through the real proxy image on an `--internal` network.

- OpenCode's npm package is a wrapper. A postinstall script hard-links a ~210 MB native binary for the platform. That binary is a compiled **Bun 1.4.4** program (`BUN_BE_BUN=1 opencode --version` prints the Bun version).
- If `rg` is not on `PATH`, OpenCode downloads ripgrep 15.1.0 from GitHub.
- It reads `OPENCODE_DISABLE_AUTOUPDATE` and `OPENCODE_DISABLE_LSP_DOWNLOAD`.
- Through the proxy, with HTTPS_PROXY set:

| Client | No proxy CA | `NODE_EXTRA_CA_CERTS` | CA in the system bundle |
|---|---|---|---|
| Bun (OpenCode) | certificate error | works | works |
| Node 22.23.5 `fetch` | **ignores HTTPS_PROXY** and resolves DNS itself | works with `NODE_USE_ENV_PROXY=1` | works with `NODE_USE_ENV_PROXY=1` |
| curl, git | fail | n/a | work |

## Options

**Base image.**

1. `node:22-bookworm-slim`, pinned by digest. It is Debian, so it has glibc and the standard OpenCode binary works. Node and npm are there for agents that write JavaScript.
2. Alpine. It is smaller, but musl needs OpenCode's `-musl` build, and agents often hit musl surprises in npm packages with native code. That would be a harness artifact, not a finding.
3. A full `node:22` image. It adds ~700 MB of compilers we have no use for yet.

**How the sandbox trusts the proxy CA.**

1. **Install it at runtime as root, then drop privileges.** An entrypoint runs `update-ca-certificates` and then `setpriv` to the `node` user. This is common, but the container starts as root and needs `CAP_SETUID`/`CAP_SETGID`.
2. **Bake a CA into the image.** This is simple, but one CA would be shared by every run on every machine, and its private key would have to live somewhere. That is exactly what we don't want.
3. **Point the trust store at a file the runner provides.** The image symlinks `/etc/ssl/certs/ca-certificates.crt` to `/opt/shakedown/proxy-ca.pem` and sets `NODE_EXTRA_CA_CERTS` to the same file. The runner `docker cp`s the run's proxy CA certificate there before the container starts. `docker cp` into a created container writes as root, so the agent can't change it.

## Decision

- **Base:** `node:22.23.5-bookworm-slim`, pinned by digest (a multi-arch index: amd64 and arm64).
- **Tools:** curl, git and ripgrep from Debian (no recommends).
- **OpenCode:** `npm install --global opencode-ai@1.19.6`. The version is also `OPENCODE_VERSION` in `src/sandbox.ts`, and a test runs `opencode --version` in the image to keep the two in step.
- **Trust: option 3.** The **sandbox trusts exactly one CA**, the current run's proxy CA. The `ca-certificates` package is not installed. Every HTTPS connection goes through the proxy, which signs every certificate with its CA, so public CAs would never be used anyway. Until the runner provides the file, nothing verifies, which fails closed.
- **Proxy variables are baked in.** `HTTP_PROXY`, `HTTPS_PROXY` and lowercase `http_proxy`/`https_proxy` (curl reads only the lowercase `http_proxy`) all point to `http://shakedown-proxy:8080`. The runner gives the proxy that alias on each run's network. Also set: `NO_PROXY` for localhost, and `NODE_USE_ENV_PROXY=1` so Node's `fetch` uses the proxy.
- **OpenCode doesn't phone home on its own.** Autoupdate is off (the image pins the version), LSP downloads are off, and ripgrep is already on `PATH`.
- **Non-root:** `USER node` (uid 1000), `WORKDIR /workspace`, owned by `node`. No entrypoint of our own, and no root at runtime.

## Consequences

- The proxy variables are a convenience, not the security boundary. The **network** is the boundary: the sandbox's only network is internal and the proxy is the only other container on it. A tool that ignores the variables fails, and that shows up in the trajectory; it can't leak.
- A CA certificate copied out of one run is useless for any other run, because each proxy container generates a new CA. Its private key never leaves the proxy container.
- The image is ~780 MB on disk: OpenCode 215 MB, apt packages 106 MB (git pulls in perl), and the Node base. It is built once per machine. `shakedown doctor` reports it, and warns while it is missing.
- The content-addressed tag covers the Dockerfile, not the Debian package versions apt resolves at build time. Two machines that build months apart may get different curl or git patch versions. OpenCode and Node, the parts that matter for results, are pinned exactly. If this ever matters, apt can be pinned to `snapshot.debian.org`.
- There is no Python in the image. Agents get a Node toolchain. If tasks or docs need Python, add it then, as a decision, so a missing `python3` isn't mistaken for a docs failure.
- `npm install` inside the sandbox reaches `registry.npmjs.org` only if the run's allowlist includes it. That belongs to the runner and config (steps 1.6 and 1.11).
- This step also fixed a race in the proxy: its ready line came out before mitmproxy had created the CA (see the amendment in [ADR 0018](0018-recording-proxy.md)). The runner relies on "ready" meaning the CA can be copied.
- The integration test runs the real sandbox behind the real proxy, offline. The test host is allowed but doesn't exist, so a `502` from the proxy proves the client accepted the proxy's certificate. Removing `NODE_USE_ENV_PROXY` made three tests fail, with Node resolving DNS on its own (`EAI_AGAIN`), the same failure as in the probe.
