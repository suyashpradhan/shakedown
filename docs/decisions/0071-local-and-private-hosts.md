# 0071. Reaching APIs on the user's machine and private networks

- Status: accepted (built in steps 7.3 and 7.4, completed in 7.6)
- Date: 2026-12-07
- Builds on: [ADR 0018](0018-recording-proxy.md) (the recording proxy), [ADR 0025](0025-proxying-library-agents.md) (proxying library agents)

## Context

The sandbox is only on an `--internal` Docker network with no route out. Everything leaves through the proxy, which is also on an egress network, and the proxy allows only listed hosts on ports 80 and 443. In-house APIs break three of those assumptions:

- **They run on other ports:** `api.staging.internal:8080`. The proxy can already allow ports per host, but the config can't express it: `allowHosts` takes hostnames only.
- **They run on the user's machine:** `localhost:3000`. Inside the sandbox, `localhost` is the sandbox itself. The proxy container's `localhost` is the proxy.
- **They're only on a VPN or private DNS.** Whether the proxy container can reach them depends on the engine: Docker Desktop and OrbStack usually route container traffic through the host's VPN, a Linux engine may not. This is untested.

None of this shows up until a run, when every task fails the same way and the report blames the docs.

## Options

1. **Run the sandbox on the host network.** It reaches everything, and it removes the boundary that makes the proxy the only way out. Rejected.
2. **Let the config name `host:port` targets, and map `localhost` to the host machine at the proxy.** The agent still uses the URL from the docs. The proxy forwards `localhost:3000` to `host.docker.internal:3000`, and only for the ports the config lists.
3. **Ask users to expose local APIs on a public tunnel** (ngrok and similar). It works today with no changes, but it puts an in-house API on the internet. That's a bad thing to recommend.

## Decision

Option 2, plus a reachability check.

```ts
allowHosts: ["api.staging.internal:8080", "localhost:3000"]
```

- **`allowHosts` accepts `host:port`.** A bare hostname still means ports 80 and 443.
- **`localhost:<port>` means the user's machine, that port only.** The proxy forwards it to `host.docker.internal:<port>`. Docker Desktop and OrbStack provide that name. On a Linux engine Shakedown adds `--add-host host.docker.internal:host-gateway` to the proxy container only, never the sandbox.
- **The sandbox must send `localhost:<port>` requests to the proxy.** Today the sandbox image sets `NO_PROXY=localhost,127.0.0.1,::1`, so they never leave the container. That exclusion may exist for processes that talk to themselves inside the sandbox, so it can't simply be removed. The first part of this step is a spike: find what relies on it, and prove that `curl`, Node's `fetch` and Python `requests` inside the sandbox reach a server on the host through the proxy. If they can't, this ADR changes before any code ships.
- **`doctor` checks reachability.** For each API host in the config, it makes one request from inside a proxy container and reports "reachable", "DNS failed" or "connection refused", with a hint for each. This catches VPN and DNS problems before a run is paid for.

## Consequences

- A local or VPN-only API can be checked without exposing it, and the sandbox boundary stays: only the listed ports on the host machine are reachable.
- **`localhost` in the config means "my machine".** That's what the user means, but it differs from what `localhost` means inside a container. The docs say this in one sentence.
- Keys for local APIs over plain HTTP: ADR 0027 refuses to send a key over `http://`. A local API without TLS gets the placeholder. That's intended. The fix is a key that isn't needed for local testing, or TLS on the local server. The error says which.
- VPN behaviour stays engine-dependent. The reachability check makes it visible; it can't fix it.

## As built (step 7.3)

The spike changed one part of the plan: **`NO_PROXY=localhost` stays.** Removing it would only help clients that honour proxy variables, and it would send the sandbox's own loopback traffic (an agent's test server talking to itself) through the proxy. Instead:

- **A forwarder in the sandbox.** For each allowed local port, a small Node script (`/opt/shakedown/local-forward.cjs`, in the sandbox image) listens on `127.0.0.1:<port>` and `[::1]:<port>` and tunnels each connection to the proxy with `CONNECT localhost:<port>`. Any client reaches it, proxy-aware or not: `curl`, Node's `fetch`, a Python script, a database driver. Ports on the host the run doesn't list have nothing listening in the sandbox, so they're refused there, and the proxy refuses them too.
- **The proxy checks, records, then forwards.** It checks `localhost:<port>` against the allowlist, records the request under the name the agent used, then sends it to `host.docker.internal:<port>` with the agent's `Host` header kept, as a local server expects. Inside a localhost tunnel, `127.0.0.1` and `::1` in the `Host` header count as `localhost`; elsewhere they mean nothing. `host.docker.internal` itself isn't allowed, so there's no second way to the host.
- **`--add-host host.docker.internal:host-gateway` goes on the proxy container only**, and only when the run allows a local port. A test inspects both containers for it, because Docker Desktop names the host machine itself and wouldn't notice it missing.
- **Ports 1024 and above only:** the forwarder runs without root. The config schema and the allowlist both refuse `localhost` without a port, or below 1024.
- **One allowlist for the whole run** (`Allowlist` in `core/src/allowlist.ts`): the model's address, the task's docs, `llms.txt` and OpenAPI URLs, its `hosts`, `allowHosts`, and served pages, each with its port. A model or docs URL on `localhost` is allowed on its own port with no `allowHosts` entry, so an Ollama model just works. A task's `hosts` can't name a port, so `localhost` there is left to `allowHosts`. Everything is checked before Docker starts.
- **ADR 0070's refusal is gone.** An agent model on this machine runs; `doctor` warns only when its port is below 1024.
- **Keys over plain HTTP** are withheld as before (ADR 0027), and the recording says so. There's no separate error.
- **Tested:** a real sandbox reaches a server on the host with `curl` and Node's `fetch` (by `localhost` and `127.0.0.1`), the other port is refused directly and through the proxy, and `host.docker.internal` is refused. A full `runAll` reaches an app on `allowHosts` and a model on its own port. The real OpenCode completes a run against an Ollama-style server on the host. Nine break checks were all caught.
- **On a Linux engine:** the same sandbox tests pass in CI on Ubuntu (Docker Engine, servers on `0.0.0.0`), as well as on Docker Desktop. **Not yet tested:** Python's `requests` (the sandbox has no Python until Phase 8), and a real Ollama model, which is a manual check.

## As built (step 7.4)

- **Where it asks from:** a short-lived container of the proxy image (`probeHosts` in `runner/src/reachability.ts`), on Docker's default network, with `--add-host host.docker.internal:host-gateway` the way a run maps the host machine. That's where a run's traffic leaves from, so a VPN or DNS setting that reaches this machine but not containers shows up. `localhost:<port>` is tried at the host machine.
- **What it does:** resolves each name and opens a TCP connection, in parallel, 5 seconds each. No HTTP request is sent and no key is involved, so it's safe against any host. Outcomes: `reachable`, `dns-failed`, `refused`, and `no-answer`, a fourth the proposal didn't name: a firewall or a VPN that drops packets gives silence, not a refusal, and the hint differs.
- **Which hosts:** the agent models, the keys' hosts, `allowHosts`, and each task's target URLs and hosts when the tasks load (a broken task folder isn't `doctor`'s to report). A bare host is tried on 443. `helperModel` is left out: Shakedown's own calls leave from this machine, not the proxy.
- **Warnings, not failures.** A network can come back, and a host may matter to only some tasks; the exit code stays for what stops every run. The verdict line became "Ready, with N warnings above." instead of "…: nothing to fix first", which these warnings made untrue.
- **Skipped** until Docker is reachable and the proxy image is built: `doctor` never builds an image. If the probe itself can't run, that's one warning.
- **Hints:** a name that doesn't resolve points at the spelling and the VPN, and at Docker's `dns` setting on a Linux engine. A refused port on this machine names the Linux `0.0.0.0` rule.
- **Tested** against the real engine, offline: a server on this machine (reachable), a closed port (refused), a name under `.invalid` (dns-failed) and an RFC 5737 documentation address (no answer). Eight break checks were all caught.

## As built (step 7.6)

Building an in-house API example (`examples/in-house-api`: a server on this machine with its own docs and key) showed that 7.3 made a local server reachable but not usable with a key. Three fixes:

- **Keys reach a local server over plain `http`.** The proxy swapped a real key in only over HTTPS, so it never crosses the internet unencrypted. A local server is almost always `http://localhost:…`, so the agent only ever sent the placeholder and got `401`. Inside a localhost tunnel the request goes from the proxy's container to the user's machine and no further, so the proxy now treats it like HTTPS for swapping. Only the tunnel decides "this machine": a plain-`http` request to another host whose Host header says `localhost` is still refused, and its key withheld.
- **Tasks may point at docs on this machine.** The task schema used Zod's `httpUrl()`, which requires a public-looking hostname, so `docsUrl: http://localhost:4010/docs` was rejected, though the docs reader and `check`'s start URL already accepted it. Tasks now use the shared `HttpUrlSchema` (http or https, any host).
- **`doctor` doesn't try a localhost key on port 443.** Keys' hosts were probed on 443; for `localhost` that's a false "nothing listens" warning. As for tasks' hosts, this machine's ports come from `allowHosts`.

Proven without a model: both example configs run their tasks' reference solutions through the real orchestrator and sandbox, in the default suite (on Docker Desktop and on Podman). With writes allowed both pass and the server receives the real key; read-only, the write task fails and the server never receives the `POST`.

