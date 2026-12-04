# 0025. Send agents that libraries create through the proxy: a Node preload

- Status: accepted
- Date: 2026-12-04
- Amends: [0019](0019-sandbox-image.md) (sandbox image)

## Context

The sandbox has one way out: the recording proxy, named in `HTTP(S)_PROXY`. ADR 0019 made the common clients use it: curl and git read the variables, `NODE_USE_ENV_PROXY=1` makes Node's `fetch` and default agents read them, and Bun (OpenCode) does on its own. A client that ignores the variables fails rather than leaking, which we called acceptable: "we can see it in the trajectory".

The Stripe example task showed where that breaks down. Stripe's Node SDK (v23) creates its own agent, `new https.Agent({ keepAlive: true })`. Node applies the proxy variables only to its default agents, so the SDK connects directly. The sandbox has no DNS and no route, and every request fails with `EAI_AGAIN api.stripe.com`. Verified in the sandbox:

| Client | Result |
|---|---|
| `fetch`, `https.get` with the default agent | through the proxy |
| `new https.Agent({ keepAlive: true })` | `EAI_AGAIN` |
| the same with `proxyEnv: process.env` | through the proxy |

Many SDKs make their own agent. When one fails like this, the agent under test sees a network error it can't fix, and Shakedown would blame the docs for a failure of our sandbox. Measuring docs honestly is the whole point of the tool, so this has to work.

## Decision

**A preload script, `/opt/shakedown/env-proxy.cjs`, loaded into every Node process with `NODE_OPTIONS=--require …`.** It wraps the `http.Agent` and `https.Agent` constructors. When code constructs one of them directly without a `proxyEnv` option, it adds `proxyEnv: process.env`, and Node's own proxy support (Node 22.21+ and 24.5+) does the rest. About twenty lines, in the image, owned by root.

Two details, each found by testing:

- **Subclasses are left alone.** npm's networking subclasses `http.Agent` and does its own proxying; with the option added, `npm install` fails with "Cannot read properties of undefined (reading 'protocol')". Classes that extend `Agent` manage their own connections, so the preload only touches direct construction.
- **The constructors are wrapped in a JavaScript `Proxy`, not replaced with a subclass.** So `instanceof https.Agent` stays true for the default agents created before the preload ran, and subclassing still works.

A new image test makes a request with a library-style agent and expects it to reach the proxy. The examples' reference-solution test (step 1.11) runs the Stripe SDK for real.

## Alternatives considered

- **A transparent proxy.** Allowed hostnames would resolve to the proxy container, which listens on 443 and 80 and picks the upstream from the TLS SNI or the `Host` header. It works for every language and leaves nothing to ignore. But it needs mitmproxy reconfigured, low ports bound, DNS answers per run and new tests, and we haven't verified it with mitmproxy 12. That's about a day against the Phase 1 date, for a gap no current example hits outside Node. It stays the general fix if a non-Node client turns up with the same problem.
- **Example tasks that avoid SDKs** (use `fetch`). Unrealistic, and any user's SDK task would still be misjudged.
- **Telling the agent to configure a proxy.** It changes the task, and a real developer's code wouldn't do it.

## Consequences

- Node SDKs that make plain agents (Stripe, and others built the same way) work in the sandbox with no change to the agent's code.
- Not covered:
  - Libraries whose `Agent` subclass ignores the proxy variables.
  - Non-Node clients that ignore them. curl, git, Bun, Python's `requests` and Go read them already.
  - An agent that overwrites `NODE_OPTIONS`. Its requests then fail as before, visibly.
- If a run's trajectory shows `EAI_AGAIN` or `ENOTFOUND` for an allowed host, suspect this gap before the docs. Phase 3's failure analysis should classify it as a sandbox failure.
- The sandbox image tag changes (the preload file is part of its hash), so existing machines rebuild the image once.
