# 0027. The proxy swaps in real keys only over HTTPS

- Status: accepted
- Date: 2026-12-04
- Amends: [0018](0018-recording-proxy.md) (recording proxy)

## Context

ADR 0018 scoped each key to its hosts: the proxy replaces the placeholder with the real value only on requests to those hosts. It said nothing about the scheme. Allowed hosts accept ports 80 and 443 by default, so an agent that wrote `http://api.stripe.com/v1/customers` sent the placeholder to the proxy, and the proxy sent the real `sk_test_` key to Stripe **unencrypted, across the internet**. Stripe would refuse plain HTTP, but by then the key has been on the wire in clear text.

The Phase 1 review found it. The proxy's own integration test showed it: it checked that the real key arrived at an upstream over `http://`, because the test's echo server spoke plain HTTP.

Agents write `http://` by mistake, and docs sometimes show it. That's exactly what a tool for testing agents has to handle safely.

## Decision

**A real key is swapped in only when the request's scheme is `https`.** Over plain HTTP the placeholder goes through unchanged, even to the key's own host, and the recording lists the key under `withheld`, as it does for a host outside the key's scope.

- One line in `shakedown_proxy.py` (`encrypted = req.scheme == "https"`), plus a unit test for an `http://` request to the scoped host.
- The proxy image test now runs an HTTPS echo server with a certificate made by `openssl` for each test run. The proxy is started with `ssl_verify_upstream_trusted_ca` pointing at it, so the proxy verifies that server as it verifies real APIs. The swap is still tested end to end, over HTTPS, and a second, plain-HTTP server checks that the key is withheld.

## Alternatives considered

- **Block plain HTTP to hosts that have a key.** Safer-looking, but it changes what the agent sees: a 403 from Shakedown instead of the API's own answer to a request without a valid key. Withholding keeps the agent's experience honest. Its mistake (using `http://`) fails the way it would in real life, and the recording shows `withheld`, which Phase 3 can report.
- **Allow only port 443 for hosts with keys.** It closes the same hole less directly: the scheme, not the port, says whether the bytes are encrypted.
- **Leave it, since Stripe refuses plain HTTP anyway.** The leak happens before the refusal. Some APIs also answer on port 80.

## Consequences

- A key can only leave the proxy inside TLS, verified against the system's CA certificates.
- An agent that uses `http://` for an API gets an authentication error from the API, as it would without Shakedown. `withheld` in `http.jsonl` tells the two cases apart: wrong host, or plain HTTP (the URL shows which).
- The image test needs `openssl` on the machine that runs the tests. macOS and the CI's Ubuntu image both have it.
