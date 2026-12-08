"""Unit tests for shakedown_proxy.py, run inside the proxy image so they use
the exact mitmproxy version the proxy runs. Started from runner's Vitest
suite (proxy-image.test.ts); run alone with:

    docker run --rm --entrypoint python3 -v "$PWD:/tests:ro" <image> /tests/test_shakedown_proxy.py
"""

import asyncio
import importlib.util
import json
import os
import sys
import tempfile
import unittest

from mitmproxy import http
from mitmproxy.flow import Error
from mitmproxy.test import tflow

REAL = "sk_test_REALVALUE0123456789"
PLACEHOLDER = "sk_test_shakedown_placeholder_0001"
RO_REAL = "zl_REALREADONLYVALUE0123456789"
RO_PLACEHOLDER = "zl_shakedown_placeholder_readonly_0001"
LOCAL_REAL = "local_REALVALUE0123456789"
LOCAL_PLACEHOLDER = "local_shakedown_placeholder_0001"
WORK = tempfile.mkdtemp()
RECORDS = os.path.join(WORK, "http.jsonl")
CONFIG = {
    "allow": [
        {"host": "api.stripe.com", "category": "target"},
        {"host": "docs.stripe.com", "category": "target"},
        {"host": "openrouter.ai", "category": "llm"},
        {"host": "localhost", "ports": [8000], "category": "other"},
        {"host": "api.readonly.example", "methods": ["GET", "HEAD", "OPTIONS"], "category": "target"},
    ],
    "secrets": [
        {"name": "STRIPE_SECRET_KEY", "placeholder": PLACEHOLDER, "value": REAL, "hosts": ["api.stripe.com"]},
        {
            "name": "READONLY_KEY",
            "placeholder": RO_PLACEHOLDER,
            "value": RO_REAL,
            "hosts": ["api.readonly.example"],
        },
        {"name": "LOCAL_KEY", "placeholder": LOCAL_PLACEHOLDER, "value": LOCAL_REAL, "hosts": ["localhost"]},
    ],
    "serve": [
        {
            "host": "docs.stripe.com",
            "path": "/payments/quickstart/",
            "contentType": "text/markdown; charset=utf-8",
            "body": "# Quickstart\n\nPatched page.\n",
            "label": "fix",
        },
    ],
    "bodyPreviewBytes": 32,
    "recordPath": RECORDS,
}
config_path = os.path.join(WORK, "proxy.json")
with open(config_path, "w") as f:
    json.dump(CONFIG, f)
os.environ["SHAKEDOWN_PROXY_CONFIG"] = config_path

HERE = os.path.dirname(os.path.abspath(__file__))
ADDON = os.environ.get("SHAKEDOWN_ADDON", os.path.join(HERE, "shakedown_proxy.py"))
spec = importlib.util.spec_from_file_location("shakedown_proxy", ADDON)
sp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sp)
proxy = sp.addons[0]


def request_flow(host, path="/v1/charges", port=443, headers=None, content=b"", method="POST"):
    req = http.Request.make(method, f"https://{host}:{port}{path}", content, headers or {})
    return tflow.tflow(req=req)


def records():
    with open(RECORDS) as f:
        return [json.loads(line) for line in f if line.strip()]


def complete(flow, status=200, content=b"ok", headers=None):
    proxy.request(flow)
    if flow.response is None:
        flow.response = http.Response.make(status, content, headers or {"Content-Type": "text/plain"})
    proxy.response(flow)
    return records()[-1]


class Allowlist(unittest.TestCase):
    def test_refuses_unknown_host_at_connect_time(self):
        flow = tflow.tflow(req=http.Request.make("CONNECT", "https://evil.example:443/"))
        flow.request.host, flow.request.port = "evil.example", 443
        proxy.http_connect(flow)
        self.assertEqual(flow.response.status_code, 403)
        record = records()[-1]
        self.assertEqual(record["blocked"]["rule"], "allowlist")
        self.assertIn("evil.example is not in the allowlist", record["blocked"]["reason"])
        self.assertEqual(record["request"]["method"], "CONNECT")

    def test_allows_known_host_on_default_ports(self):
        flow = tflow.tflow(req=http.Request.make("CONNECT", "https://api.stripe.com:443/"))
        flow.request.host, flow.request.port = "api.stripe.com", 443
        proxy.http_connect(flow)
        self.assertIsNone(flow.response)

    def test_refuses_known_host_on_other_port(self):
        flow = request_flow("api.stripe.com", port=22)
        proxy.request(flow)
        self.assertEqual(flow.response.status_code, 403)
        self.assertIn("port 22 is not allowed", records()[-1]["blocked"]["reason"])

    def test_refuses_host_header_pointing_elsewhere(self):
        flow = request_flow("api.stripe.com")
        # Set after construction: Request.make rewrites Host from the URL.
        flow.request.headers["Host"] = "evil.example"
        proxy.request(flow)
        self.assertEqual(flow.response.status_code, 403)

    def test_host_matching_ignores_case(self):
        flow = request_flow("API.Stripe.COM")
        proxy.request(flow)
        self.assertIsNone(flow.response)

    def test_kills_raw_tcp(self):
        flow = tflow.ttcpflow()
        proxy.tcp_start(flow)
        self.assertEqual(flow.error.msg, "Connection killed.")
        self.assertEqual(records()[-1]["blocked"]["rule"], "non-http")


class LocalHost(unittest.TestCase):
    """localhost in the allowlist is the user's machine, on its listed ports only (ADR 0071)."""

    def local_flow(self, port=8000, host_header=None, path="/health"):
        req = http.Request.make("GET", f"http://localhost:{port}{path}")
        # Set after construction: Request.make writes no Host header, a real client does.
        req.headers["Host"] = host_header or f"localhost:{port}"
        return tflow.tflow(req=req)

    def test_sends_a_listed_port_to_the_host_machine_and_keeps_the_host_header(self):
        flow = self.local_flow()
        proxy.request(flow)
        self.assertIsNone(flow.response)
        self.assertEqual(flow.request.host, "host.docker.internal")
        self.assertEqual(flow.request.port, 8000)
        self.assertEqual(flow.request.headers["Host"], "localhost:8000")

    def test_records_it_as_localhost(self):
        record = complete(self.local_flow(path="/recorded"))
        self.assertEqual(record["request"]["url"], "http://localhost:8000/recorded")

    def test_refuses_any_other_port(self):
        for port in (80, 443, 8001):
            with self.subTest(port=port):
                flow = self.local_flow(port=port)
                proxy.request(flow)
                self.assertEqual(flow.response.status_code, 403)
                self.assertIn(f"port {port} is not allowed for localhost", records()[-1]["blocked"]["reason"])
                self.assertEqual(flow.request.host, "localhost")

    def test_reads_loopback_addresses_in_the_host_header_as_localhost(self):
        for name in ("127.0.0.1:8000", "[::1]:8000"):
            with self.subTest(name=name):
                flow = self.local_flow(host_header=name)
                proxy.request(flow)
                self.assertIsNone(flow.response)
                self.assertEqual(flow.request.headers["Host"], name)

    def test_still_refuses_a_host_header_naming_another_host(self):
        flow = self.local_flow(host_header="api.stripe.com")
        proxy.request(flow)
        self.assertEqual(flow.response.status_code, 403)

    def test_loopback_names_mean_nothing_outside_a_localhost_tunnel(self):
        flow = request_flow("api.stripe.com", method="GET")
        flow.request.headers["Host"] = "127.0.0.1"
        proxy.request(flow)
        self.assertEqual(flow.response.status_code, 403)

    def test_swaps_a_key_in_over_plain_http_to_this_machine(self):
        # A local server is plain http, and the request never leaves the
        # machine: proxy container to host. The internet rule doesn't apply.
        flow = self.local_flow()
        flow.request.headers["X-Api-Key"] = LOCAL_PLACEHOLDER
        proxy.request(flow)
        self.assertEqual(flow.request.headers["X-Api-Key"], LOCAL_REAL)
        flow.response = http.Response.make(200, b"ok", {"Content-Type": "text/plain"})
        proxy.response(flow)
        record = records()[-1]
        self.assertEqual(record["request"]["headers"]["X-Api-Key"], LOCAL_PLACEHOLDER)
        self.assertEqual(record["secrets"], {"swapped": ["LOCAL_KEY"], "withheld": []})

    def test_still_withholds_a_key_scoped_elsewhere_from_this_machine(self):
        flow = self.local_flow()
        flow.request.headers["Authorization"] = f"Bearer {PLACEHOLDER}"
        record = complete(flow)
        self.assertEqual(flow.request.headers["Authorization"], f"Bearer {PLACEHOLDER}")
        self.assertEqual(record["secrets"], {"swapped": [], "withheld": ["STRIPE_SECRET_KEY"]})

    def test_withholds_a_local_key_from_a_plain_http_host_that_only_calls_itself_localhost(self):
        # Only the tunnel decides "this machine", never a Host header.
        req = http.Request.make("GET", "http://api.stripe.com/", b"", {"X-Api-Key": LOCAL_PLACEHOLDER})
        req.headers["Host"] = "localhost:8000"
        flow = tflow.tflow(req=req)
        proxy.request(flow)
        self.assertEqual(flow.response.status_code, 403)
        self.assertEqual(flow.request.headers["X-Api-Key"], LOCAL_PLACEHOLDER)

    def test_the_host_machine_by_name_is_not_in_the_allowlist(self):
        req = http.Request.make("GET", "http://host.docker.internal:8000/")
        flow = tflow.tflow(req=req)
        proxy.request(flow)
        self.assertEqual(flow.response.status_code, 403)
        self.assertIn("host.docker.internal is not in the allowlist", records()[-1]["blocked"]["reason"])


class Methods(unittest.TestCase):
    """A read-only key's hosts accept only the methods listed (ADR 0069)."""

    def test_lets_a_read_through_with_the_real_key(self):
        flow = request_flow(
            "api.readonly.example", path="/v2/users", method="GET",
            headers={"api-key": RO_PLACEHOLDER},
        )
        proxy.request(flow)
        self.assertIsNone(flow.response)
        self.assertEqual(flow.request.headers["api-key"], RO_REAL)

    def test_refuses_a_write_before_it_leaves_and_never_swaps_the_key(self):
        flow = request_flow(
            "api.readonly.example", path="/v2/users/42", method="DELETE",
            headers={"api-key": RO_PLACEHOLDER},
        )
        proxy.request(flow)
        self.assertEqual(flow.response.status_code, 403)
        self.assertIn(b"DELETE is not allowed for api.readonly.example", flow.response.content)
        self.assertIn(b"GET, HEAD, OPTIONS", flow.response.content)
        # Nothing was sent, so the real key was never put in.
        self.assertEqual(flow.request.headers["api-key"], RO_PLACEHOLDER)
        record = records()[-1]
        self.assertEqual(record["blocked"]["rule"], "method")
        self.assertEqual(record["request"]["method"], "DELETE")
        self.assertNotIn("secrets", record)

    def test_refuses_a_write_without_the_key_too(self):
        flow = request_flow("api.readonly.example", path="/v2/users", method="POST")
        proxy.request(flow)
        self.assertEqual(flow.response.status_code, 403)
        self.assertEqual(records()[-1]["blocked"]["rule"], "method")

    def test_refuses_a_write_sent_to_an_open_host_with_the_read_only_host_in_host(self):
        flow = request_flow("api.stripe.com", method="PUT")
        # Set after construction: Request.make rewrites Host from the URL.
        flow.request.headers["Host"] = "api.readonly.example"
        proxy.request(flow)
        self.assertEqual(flow.response.status_code, 403)
        self.assertEqual(records()[-1]["blocked"]["rule"], "method")

    def test_hosts_without_a_limit_accept_any_method(self):
        flow = request_flow("api.stripe.com", method="DELETE")
        proxy.request(flow)
        self.assertIsNone(flow.response)


class Keys(unittest.TestCase):
    def test_swaps_placeholder_for_real_key_on_scoped_host(self):
        flow = request_flow("api.stripe.com", headers={"Authorization": f"Bearer {PLACEHOLDER}"})
        proxy.request(flow)
        self.assertEqual(flow.request.headers["Authorization"], f"Bearer {REAL}")

    def test_swaps_in_query_and_body_too(self):
        flow = request_flow(
            "api.stripe.com", path=f"/v1/x?key={PLACEHOLDER}", content=f"key={PLACEHOLDER}".encode()
        )
        proxy.request(flow)
        self.assertIn(REAL, flow.request.path)
        self.assertIn(REAL.encode(), flow.request.content)

    def test_withholds_key_from_other_allowed_hosts(self):
        flow = request_flow("docs.stripe.com", headers={"Authorization": f"Bearer {PLACEHOLDER}"})
        record = complete(flow)
        self.assertEqual(flow.request.headers["Authorization"], f"Bearer {PLACEHOLDER}")
        self.assertEqual(record["secrets"], {"swapped": [], "withheld": ["STRIPE_SECRET_KEY"]})

    def test_withholds_key_over_plain_http_even_from_its_own_host(self):
        req = http.Request.make(
            "POST", "http://api.stripe.com/v1/charges", b"", {"Authorization": f"Bearer {PLACEHOLDER}"}
        )
        flow = tflow.tflow(req=req)
        record = complete(flow)
        self.assertEqual(flow.request.headers["Authorization"], f"Bearer {PLACEHOLDER}")
        self.assertEqual(record["secrets"], {"swapped": [], "withheld": ["STRIPE_SECRET_KEY"]})

    def test_records_the_request_as_sent_by_the_agent(self):
        flow = request_flow("api.stripe.com", headers={"Authorization": f"Bearer {PLACEHOLDER}"})
        record = complete(flow)
        self.assertEqual(record["request"]["headers"]["Authorization"], f"Bearer {PLACEHOLDER}")
        self.assertEqual(record["secrets"], {"swapped": ["STRIPE_SECRET_KEY"], "withheld": []})

    def test_hides_a_real_key_echoed_in_the_response(self):
        flow = request_flow("api.stripe.com", headers={"Authorization": f"Bearer {PLACEHOLDER}"})
        record = complete(flow, content=f'{{"echo":"{REAL}"}}'.encode(), headers={"X-Key": REAL})
        self.assertNotIn(REAL.encode(), flow.response.content)
        self.assertEqual(flow.response.headers["X-Key"], PLACEHOLDER)
        self.assertNotIn(REAL, json.dumps(record))

    def test_puts_placeholders_back_in_the_request_after_forwarding(self):
        flow = request_flow("api.stripe.com", headers={"Authorization": f"Bearer {PLACEHOLDER}"})
        complete(flow)
        self.assertEqual(flow.request.headers["Authorization"], f"Bearer {PLACEHOLDER}")

    def test_last_line_of_defense_redacts_whatever_reaches_the_writer(self):
        # The layers above keep real values out of records; this one catches
        # anything they miss, e.g. a value that arrived by some other path.
        proxy._write({"id": "x", "note": f"leaked {REAL}"})
        self.assertEqual(records()[-1]["note"], f"leaked {PLACEHOLDER}")

    def test_no_real_key_anywhere_in_the_recording(self):
        with open(RECORDS) as f:
            self.assertNotIn(REAL, f.read())


class Recording(unittest.TestCase):
    def test_record_shape(self):
        flow = request_flow("openrouter.ai", path="/api/v1/chat", content=b'{"model":"x"}',
                            headers={"Content-Type": "application/json"})
        record = complete(flow, status=201, content=b'{"id":"gen-1"}', headers={"Content-Type": "application/json"})
        self.assertEqual(record["category"], "llm")
        self.assertEqual(record["request"]["method"], "POST")
        self.assertEqual(record["request"]["url"], "https://openrouter.ai/api/v1/chat")
        self.assertEqual(record["request"]["body"]["text"], '{"model":"x"}')
        self.assertEqual(record["response"]["status"], 201)
        self.assertTrue(record["startedAt"].endswith("Z"))
        self.assertIsInstance(record["durationMs"], int)

    def test_truncates_large_bodies_and_keeps_the_real_size(self):
        flow = request_flow("openrouter.ai", content=b"a" * 100)
        body = complete(flow)["request"]["body"]
        self.assertEqual((len(body["text"]), body["totalBytes"], body["truncated"]), (32, 100, True))

    def test_cuts_multibyte_text_cleanly(self):
        flow = request_flow("openrouter.ai", content=("é" * 40).encode())
        self.assertEqual(complete(flow)["request"]["body"]["text"], "é" * 16)

    def test_describes_binary_bodies_instead_of_dumping_them(self):
        # The first 32 bytes are valid UTF-8 control characters: judge the whole body.
        flow = request_flow("openrouter.ai", content=bytes(range(256)))
        self.assertEqual(complete(flow)["request"]["body"]["text"], "<256 bytes of binary data>")

    def test_treats_nul_bytes_as_binary(self):
        flow = request_flow("openrouter.ai", content=b"PK\x00\x00zip")
        self.assertEqual(complete(flow)["request"]["body"]["text"], "<7 bytes of binary data>")

    def test_records_upstream_errors(self):
        flow = request_flow("openrouter.ai")
        proxy.request(flow)
        flow.error = Error("connection refused")
        proxy.error(flow)
        record = records()[-1]
        self.assertEqual(record["error"], "connection refused")
        self.assertNotIn("response", record)


class Serve(unittest.TestCase):
    def served(self, host="docs.stripe.com", path="/payments/quickstart", method="GET"):
        flow = request_flow(host, path, method=method)
        proxy.request(flow)
        return flow

    def test_answers_a_listed_page_itself_and_records_which_version(self):
        flow = self.served()
        # The response exists before any upstream connection: nothing was sent on.
        self.assertIsNotNone(flow.response)
        self.assertEqual(flow.response.status_code, 200)
        self.assertEqual(flow.response.headers["content-type"], "text/markdown; charset=utf-8")
        self.assertEqual(flow.response.get_text(), "# Quickstart\n\nPatched page.\n")
        record = records()[-1]
        self.assertEqual(record["served"], {"label": "fix"})
        self.assertEqual(record["category"], "target")
        self.assertEqual(record["response"]["status"], 200)
        proxy.response(flow)  # mitmproxy still calls the response hook: no second record
        self.assertEqual(records()[-1]["id"], record["id"])
        self.assertEqual(sum(1 for r in records() if r["id"] == record["id"]), 1)

    def test_matches_with_or_without_trailing_slash_query_or_escapes(self):
        for path in ["/payments/quickstart/", "/payments/quickstart?lang=node", "/payments/%71uickstart"]:
            self.assertIsNotNone(self.served(path=path).response, path)

    def test_leaves_other_paths_hosts_and_methods_alone(self):
        for flow in [
            self.served(path="/payments/quickstart/more"),
            self.served(host="api.stripe.com"),
            self.served(method="POST"),
        ]:
            self.assertIsNone(flow.response)

    def test_still_refuses_what_the_allowlist_refuses(self):
        flow = request_flow("docs.stripe.com", "/payments/quickstart", port=8443, method="GET")
        proxy.request(flow)
        self.assertEqual(flow.response.status_code, 403)


class FailsClosed(unittest.TestCase):
    def test_refuses_to_load_without_config(self):
        with self.assertRaises(FileNotFoundError):
            sp.ShakedownProxy.from_file(os.path.join(WORK, "missing.json"))

    def test_refuses_a_placeholder_equal_to_the_value(self):
        bad = dict(CONFIG, secrets=[{"name": "K", "placeholder": "same", "value": "same", "hosts": ["a.b"]}])
        with self.assertRaises(ValueError):
            sp.ShakedownProxy(bad)


class Readiness(unittest.TestCase):
    """READY_LINE must mean "the CA can be copied and the port accepts
    connections", whatever order mitmproxy runs its hooks in."""

    def test_a_certificate_counts_only_once_written_in_full(self):
        path = os.path.join(WORK, "ca-cert.pem")
        self.assertFalse(sp._complete_pem(path))  # not there yet
        with open(path, "w") as f:
            f.write("")
        self.assertFalse(sp._complete_pem(path))  # created, nothing written
        with open(path, "w") as f:
            f.write("-----BEGIN CERTIFICATE-----\nMIIB")
        self.assertFalse(sp._complete_pem(path))  # half written
        with open(path, "w") as f:
            f.write("-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n")
        self.assertTrue(sp._complete_pem(path))

    def test_a_port_counts_only_once_something_listens(self):
        async def check():
            server = await asyncio.start_server(lambda r, w: w.close(), "127.0.0.1", 0)
            port = server.sockets[0].getsockname()[1]
            self.assertTrue(await sp._accepts_connections(port))
            server.close()
            await server.wait_closed()
            self.assertFalse(await sp._accepts_connections(port))

        asyncio.run(check())


if __name__ == "__main__":
    unittest.main(verbosity=2)
