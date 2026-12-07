# 0071. Reaching APIs on the user's machine and private networks

- Status: proposed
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
