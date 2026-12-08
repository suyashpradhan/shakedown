"""Shakedown's recording proxy, as a mitmproxy addon.

Every request from the sandbox passes through here. For each one:

1. Refuse hosts and ports that aren't allowed (at CONNECT time for HTTPS, so
   no TLS connection is ever made to a refused host).
   Refuse methods a host doesn't allow (a read-only key's hosts, ADR 0069),
   answering 403 here so the request never reaches the API.
2. Record the request exactly as the agent sent it, with placeholder keys.
3. Swap placeholders for real keys, but only on HTTPS requests to the hosts
   each key is scoped to.
4. On the way back, swap any real key in the response back to its
   placeholder, so neither the agent nor the recording ever holds one.

A GET for a page in the config's `serve` list is answered here, with the
page's text, and never sent on: experiments use it to show agents a docs page
with a fix applied, or the same page unpatched (ADR 0042).

Recordings are JSON lines matching HttpExchangeSchema in
@shakedownhq/schemas. Without a valid config the addon refuses to load, and
mitmdump exits: the proxy fails closed rather than running open.
"""

from __future__ import annotations

import asyncio
import json
import os
import time
import urllib.parse
from datetime import datetime, timezone
from typing import Any

from mitmproxy import ctx, http, tcp

CONFIG_PATH = os.environ.get("SHAKEDOWN_PROXY_CONFIG", "/config/proxy.json")
READY_LINE = "shakedown-proxy: ready"
DEFAULT_PORTS = (80, 443)

# What `localhost` in the config means: the user's machine (ADR 0071). Docker
# Desktop and OrbStack name it; elsewhere the runner maps it on this container
# only (--add-host host.docker.internal:host-gateway), never on the sandbox.
LOCAL_HOST = "localhost"
HOST_MACHINE = "host.docker.internal"


def _complete_pem(path: str) -> bool:
    """True once the certificate file exists and has been written in full."""
    try:
        with open(path, encoding="ascii") as f:
            return f.read().rstrip().endswith("-----END CERTIFICATE-----")
    except (OSError, UnicodeDecodeError):
        return False


async def _accepts_connections(port: int) -> bool:
    try:
        _, writer = await asyncio.open_connection("127.0.0.1", port)
    except OSError:
        return False
    writer.close()
    await writer.wait_closed()
    return True


class Secret:
    def __init__(self, name: str, placeholder: str, value: str, hosts: list[str]):
        if not placeholder or not value or placeholder == value:
            raise ValueError(f"secret {name}: placeholder and value must be non-empty and different")
        self.name = name
        self.placeholder = placeholder
        self.value = value
        self.hosts = {h.lower() for h in hosts}


class ShakedownProxy:
    def __init__(self, config: dict[str, Any]):
        self.allow: dict[str, dict[str, Any]] = {}
        for entry in config["allow"]:
            self.allow[entry["host"].lower()] = {
                "ports": set(entry.get("ports") or DEFAULT_PORTS),
                # None means any method.
                "methods": set(entry["methods"]) if entry.get("methods") else None,
                "category": entry["category"],
            }
        self.secrets = [
            Secret(s["name"], s["placeholder"], s["value"], s["hosts"]) for s in config["secrets"]
        ]
        self.serve: dict[tuple[str, str], dict[str, str]] = {}
        for page in config.get("serve", []):
            self.serve[(page["host"].lower(), _route(page["path"]))] = page
        self.preview_bytes = int(config.get("bodyPreviewBytes", 65536))
        self._out = open(config["recordPath"], "a", encoding="utf-8")

    @classmethod
    def from_file(cls, path: str) -> ShakedownProxy:
        with open(path, encoding="utf-8") as f:
            return cls(json.load(f))

    # ── mitmproxy hooks ────────────────────────────────────────────────────

    def running(self) -> None:
        # The runner waits for READY_LINE, then copies the CA out and starts
        # the sandbox. Printing it right here would be too early: mitmproxy
        # runs `running` hooks in addon order, and script addons like this one
        # come before TlsConfig, which creates the CA in *its* `running`, and
        # before the listener is necessarily up. So announce from a task,
        # once both can actually be observed. (Keep a reference: asyncio holds
        # tasks only weakly.)
        self._ready_task = asyncio.get_running_loop().create_task(self._announce_when_ready())

    async def _announce_when_ready(self) -> None:
        ca_cert = os.path.join(os.path.expanduser(ctx.options.confdir), "mitmproxy-ca-cert.pem")
        port = ctx.options.listen_port or 8080
        while not (_complete_pem(ca_cert) and await _accepts_connections(port)):
            await asyncio.sleep(0.05)
        print(READY_LINE, flush=True)

    def http_connect(self, flow: http.HTTPFlow) -> None:
        reason = self._refusal(flow.request.host, flow.request.port)
        if reason is not None:
            self._block(flow, reason)

    def request(self, flow: http.HTTPFlow) -> None:
        if flow.response is not None:
            return
        req = flow.request
        named = _local_alias(req.host, req.pretty_host)
        # Check the connection target and the Host header: a request inside an
        # allowed tunnel must not reach a different virtual host.
        reason = self._refusal(req.host, req.port) or self._refusal(named, req.port)
        if reason is not None:
            self._block(flow, reason)
            return
        reason = self._method_refusal(req.host, req.method) or self._method_refusal(
            named, req.method
        )
        if reason is not None:
            self._block(flow, reason, rule="method")
            return
        page = self.serve.get((named.lower(), _route(req.path)))
        if page is not None and req.method == "GET":
            self._serve(flow, page)
            return
        flow.metadata["shakedown.request"] = self._snapshot(req)
        flow.metadata["shakedown.secrets"] = self._swap_in(req)
        if req.host.lower() == LOCAL_HOST:
            # Checked and recorded as localhost:<port>; sent to the host machine,
            # with the Host header the agent wrote, as a local server expects.
            host_header = req.headers.get("host")
            req.host = HOST_MACHINE
            if host_header is not None:
                req.headers["host"] = host_header

    def response(self, flow: http.HTTPFlow) -> None:
        if flow.metadata.get("shakedown.recorded") or flow.response is None:
            return
        self._scrub(flow.response)
        self._scrub(flow.request)
        self._record(flow)

    def error(self, flow: http.HTTPFlow) -> None:
        if flow.metadata.get("shakedown.recorded"):
            return
        self._scrub(flow.request)
        if flow.response is not None:
            self._scrub(flow.response)
        self._record(flow, error=flow.error.msg if flow.error else "unknown error")

    def tcp_start(self, flow: tcp.TCPFlow) -> None:
        # Raw TCP inside an allowed tunnel can't be recorded, so it isn't allowed.
        address = flow.server_conn.address
        host, port = (address[0], address[1]) if address else ("unknown", 0)
        self._write(
            {
                "id": flow.id,
                "startedAt": _iso(flow.timestamp_created),
                "durationMs": 0,
                "category": "other",
                "request": {"method": "TCP", "url": f"{host}:{port}", "host": host, "headers": {}},
                "blocked": {"rule": "non-http", "reason": "only HTTP(S) traffic is allowed"},
            }
        )
        flow.kill()

    def done(self) -> None:
        self._out.close()

    # ── decisions ──────────────────────────────────────────────────────────

    def _refusal(self, host: str, port: int) -> str | None:
        entry = self.allow.get(host.lower())
        if entry is None:
            return f"{host} is not in the allowlist"
        if port not in entry["ports"]:
            return f"port {port} is not allowed for {host}"
        return None

    def _method_refusal(self, host: str, method: str) -> str | None:
        entry = self.allow.get(host.lower())
        if entry is None or entry["methods"] is None or method.upper() in entry["methods"]:
            return None
        allowed = ", ".join(sorted(entry["methods"]))
        return f"{method} is not allowed for {host}, which only accepts {allowed}"

    def _block(self, flow: http.HTTPFlow, reason: str, rule: str = "allowlist") -> None:
        flow.metadata["shakedown.request"] = self._snapshot(flow.request)
        flow.response = http.Response.make(
            403, f"Blocked by Shakedown: {reason}.\n", {"Content-Type": "text/plain"}
        )
        self._record(flow, blocked={"rule": rule, "reason": reason})

    def _serve(self, flow: http.HTTPFlow, page: dict[str, str]) -> None:
        # Answered here: nothing is sent upstream, so no key is swapped in.
        flow.metadata["shakedown.request"] = self._snapshot(flow.request)
        flow.response = http.Response.make(
            200, page["body"].encode("utf-8"), {"Content-Type": page["contentType"]}
        )
        self._record(flow, served=page["label"])

    # ── keys ───────────────────────────────────────────────────────────────

    def _swap_in(self, req: http.Request) -> dict[str, list[str]]:
        """Placeholder → real value, only to hosts the key is scoped to, and only privately."""
        host = req.host.lower()
        # Over plain HTTP the real key would cross the internet unencrypted,
        # even to its own host (`http://api.stripe.com`). The agent gets the
        # API's answer to a placeholder instead, which is the honest result of
        # using http://. A localhost tunnel is the exception: it goes from this
        # container to the user's machine and no further (ADR 0071).
        encrypted = req.scheme == "https" or host == LOCAL_HOST
        swapped: list[str] = []
        withheld: list[str] = []
        for secret in self.secrets:
            if not _contains(req, secret.placeholder):
                continue
            if encrypted and host in secret.hosts:
                _replace(req, secret.placeholder, secret.value)
                swapped.append(secret.name)
            else:
                withheld.append(secret.name)
        return {"swapped": swapped, "withheld": withheld}

    def _scrub(self, message: http.Message) -> None:
        """Real value → placeholder, everywhere, whatever the host."""
        for secret in self.secrets:
            _replace(message, secret.value, secret.placeholder)

    def _redact(self, text: str) -> str:
        for secret in self.secrets:
            text = text.replace(secret.value, secret.placeholder)
        return text

    # ── recording ──────────────────────────────────────────────────────────

    def _snapshot(self, req: http.Request) -> dict[str, Any]:
        snapshot: dict[str, Any] = {
            "method": req.method,
            "url": req.pretty_url if req.method != "CONNECT" else f"{req.host}:{req.port}",
            "host": req.pretty_host,
            "headers": _headers(req.headers),
        }
        body = self._preview(req)
        if body is not None:
            snapshot["body"] = body
        return snapshot

    def _record(
        self,
        flow: http.HTTPFlow,
        blocked: dict[str, str] | None = None,
        error: str | None = None,
        served: str | None = None,
    ) -> None:
        flow.metadata["shakedown.recorded"] = True
        req = flow.request
        entry = self.allow.get(req.host.lower())
        end = flow.response.timestamp_end if flow.response and flow.response.timestamp_end else time.time()
        record: dict[str, Any] = {
            "id": flow.id,
            "startedAt": _iso(req.timestamp_start),
            "durationMs": max(0, round((end - req.timestamp_start) * 1000)),
            "category": entry["category"] if entry and blocked is None else "other",
            "request": flow.metadata.get("shakedown.request") or self._snapshot(req),
        }
        if flow.response is not None:
            response: dict[str, Any] = {
                "status": flow.response.status_code,
                "headers": _headers(flow.response.headers),
            }
            body = self._preview(flow.response)
            if body is not None:
                response["body"] = body
            record["response"] = response
        if blocked is not None:
            record["blocked"] = blocked
        if error is not None:
            record["error"] = error
        if served is not None:
            record["served"] = {"label": served}
        secrets = flow.metadata.get("shakedown.secrets")
        if secrets and (secrets["swapped"] or secrets["withheld"]):
            record["secrets"] = secrets
        self._write(record)

    def _write(self, record: dict[str, Any]) -> None:
        # Last line of defense: no real value is ever written, whatever path
        # it took to get into the record.
        line = self._redact(json.dumps(record, ensure_ascii=False, separators=(",", ":")))
        self._out.write(line + "\n")
        self._out.flush()

    def _preview(self, message: http.Message) -> dict[str, Any] | None:
        content = message.get_content(strict=False)
        if not content:
            return None
        if _is_text(content):
            # errors="ignore" drops a multi-byte character split by the cut.
            text = content[: self.preview_bytes].decode("utf-8", errors="ignore")
        else:
            text = f"<{len(content)} bytes of binary data>"
        preview: dict[str, Any] = {
            "text": text,
            "totalBytes": len(content),
            "truncated": len(content) > self.preview_bytes,
        }
        content_type = message.headers.get("content-type")
        if content_type:
            preview["contentType"] = content_type
        return preview


def _route(path: str) -> str:
    """The path as `serve` matches it. Same as servedPath in runner/src/proxy.ts."""
    bare = path.split("?", 1)[0].split("#", 1)[0]
    return urllib.parse.unquote(bare).rstrip("/") or "/"


def _contains(message: http.Message, needle: str) -> bool:
    if any(needle in v for v in message.headers.values()):
        return True
    if isinstance(message, http.Request) and needle in message.path:
        return True
    content = message.get_content(strict=False)
    return bool(content) and needle.encode() in content


def _replace(message: http.Message, old: str, new: str) -> None:
    for name in list(message.headers.keys()):
        values = message.headers.get_all(name)
        if any(old in v for v in values):
            message.headers.set_all(name, [v.replace(old, new) for v in values])
    if isinstance(message, http.Request) and old in message.path:
        message.path = message.path.replace(old, new)
    content = message.get_content(strict=False)
    if content and old.encode() in content:
        message.set_content(content.replace(old.encode(), new.encode()))


def _is_text(content: bytes) -> bool:
    """Valid UTF-8 with no NUL bytes. Judged on the whole body, not the preview."""
    if b"\x00" in content:
        return False
    try:
        content.decode("utf-8")
    except UnicodeDecodeError:
        return False
    return True


def _headers(headers: http.Headers) -> dict[str, str]:
    return {name: ", ".join(headers.get_all(name)) for name in headers.keys()}


def _local_alias(host: str, named: str) -> str:
    """The Host header's name, with 127.0.0.1 and ::1 read as localhost inside a localhost tunnel."""
    if host.lower() == LOCAL_HOST and named.strip("[]") in ("127.0.0.1", "::1"):
        return LOCAL_HOST
    return named


def _iso(timestamp: float) -> str:
    moment = datetime.fromtimestamp(timestamp, tz=timezone.utc)
    return moment.isoformat(timespec="milliseconds").replace("+00:00", "Z")


addons = [ShakedownProxy.from_file(CONFIG_PATH)]
