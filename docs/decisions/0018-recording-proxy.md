# 0018. The recording proxy: mitmproxy with one addon, failing closed

- Status: accepted
- Date: 2026-12-03

## Context

The agent under test runs in a sandbox whose only network route is an HTTP(S) proxy. The proxy must:

- record every request and response, so we know what the agent *did*, not what it claimed;
- let real keys reach the APIs that need them, while the sandbox only ever holds placeholders;
- refuse everything not explicitly allowed;
- never write a real key to a recording or a log.

HTTPS means the proxy must terminate TLS, so the sandbox has to trust a certificate authority (CA) the proxy controls.

## Options

1. **mitmproxy with a Python addon.** A mature intercepting proxy: HTTP/1, HTTP/2, TLS interception, certificate generation and a hook API (`http_connect`, `request`, `response`, `error`, `tcp_start`). The addon is about 300 lines.
2. **A proxy written in Node.** One language across the project, but TLS interception (per-host certificates, HTTP/2, upgrades) is a large, security-sensitive piece of work to own.
3. **Squid or Envoy.** Strong at allow/deny, but key swapping and recording in the shape we need would mean plugins or Lua filters, which are harder to test than Python.

## Decision

Option 1, as `images/proxy/` in `@shakedown-dev/runner`. It uses `mitmproxy/mitmproxy:12.3.1`, pinned by digest (a multi-architecture index covering amd64 and arm64), with one addon, `shakedown_proxy.py`.

**Per request, in this order:**

1. **Allowlist.** Hosts (case-insensitive) and ports (default 80 and 443) are refused at `http_connect`, before any TLS handshake. Inside a tunnel the `Host` header is checked too, so an allowed tunnel can't reach a different virtual host. Raw non-HTTP TCP is killed, since it can't be recorded. A refusal returns `403 Blocked by Shakedown: <reason>` and is recorded.
2. **Record** the request as the agent sent it, with placeholders.
3. **Swap** placeholder → real value in headers, path and body, only for hosts in that key's scope, and only over HTTPS ([ADR 0027](0027-keys-only-over-https.md)). A placeholder sent anywhere else, or over plain HTTP, stays a placeholder and is recorded as `withheld`.
4. **Scrub** on the way back: real value → placeholder in the response (headers and body) before the agent sees it, and in the request after forwarding.
5. **Final redaction**: every line is checked for real values just before it's written.

**Fails closed.** The addon loads its config at import, so a missing or invalid config makes `mitmdump` exit. It never runs as an open proxy.

**Other choices:**

- `connection_strategy=lazy`: no upstream connection before the addon has decided.
- `flow_detail=0`: mitmproxy logs no URLs or headers.
- `http3=false`.
- Bodies are buffered (mitmproxy's default), which is what lets us record and scrub them. Streamed LLM responses (SSE) reach the agent all at once at the end instead of token by token. If an agent turns out to depend on streaming, we'll handle that in step 1.7.
- **A new CA per container.** mitmproxy generates it on start. The sandbox gets only the certificate; the private key never leaves the proxy container, and both disappear with it.
- **Config in, recordings out, via `docker cp`.** The runner copies `proxy.json` (which contains real values) into the container before starting it, and copies `/records/http.jsonl` out after. Bind mounts would expose host file ownership: on Linux the container user (uid 1000) can't write a folder owned by another uid.
- **Recordings use the shared schema.** Each line is an `HttpExchange` (with a new `secrets: { swapped, withheld }` field). An integration test parses every recorded line with the TypeScript schema, so the Python and TypeScript sides can't drift apart.
- **Images are tagged by content.** `shakedown-proxy:<sha256 of Dockerfile, .dockerignore and addon>[:12]`. Changing the addon changes the tag, so a stale image is never used and an unchanged one is never rebuilt.

## Consequences

- Python appears in the repo. It runs only inside the image, so contributors don't need Python installed. Its tests run inside the image too, started from Vitest, so `pnpm test` covers them.
- The image is about 380 MB. The first build downloads it; doctor warns while it's missing.
- The config file briefly exists on the host (a 0700 folder, deleted right after `docker cp`). Step 1.6 may replace that with a tar stream on stdin so it never touches disk.
- **Amended in step 1.5 ([ADR 0019](0019-sandbox-image.md)):** the ready line used to be printed from the addon's `running` hook. mitmproxy runs script addons' hooks *before* `TlsConfig`'s, and `TlsConfig` creates the CA in its own `running` hook, so "ready" came out before the CA existed. About 1 start in 8 lost the race. The addon now prints it from a task, once the CA certificate is fully written and the port accepts connections.
- Every guard was tested by removing it and watching a test fail. Removing only the final redaction failed nothing at first (the other layers covered it), so a direct test was added.
