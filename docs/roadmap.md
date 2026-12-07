# Roadmap

Phases 0–6 are built and released as 0.1.x ([architecture](architecture.md) has the current picture). This page holds what's planned next. Each step follows the same rule as before: one step at a time, an ADR for each decision, tests (including break checks of every guard) as part of done, and a learning-log entry.

## Phase 7: in-house APIs

**Goal:** a team can check the docs of its own API (one that needs a key, has no sandbox, runs on a private network or the user's machine) using its own model gateway, without Docker Desktop, and without risking its data.

**Why:** the first users with their own APIs will hit these walls before anything else. Two real examples:

- **AiPrise** has a separate sandbox (`api-sandbox.aiprise.com`, its own keys, no billing). It works today once the key is scoped to the sandbox host.
- **Zluri** has only production (`api-ext.zluri.com`), with `DELETE` on users and workflows. Today nothing stops an agent from writing to a real tenant.

### Steps

| Step | What | ADR | Done when |
|---|---|---|---|
| 7.1 | **Read-only keys.** `methods` on each secret, read-only by default. The proxy refuses other methods on those hosts with a clear 403, the recording marks it, the task writer is told, and `doctor` shows it. The Stripe example gets `methods: "any"`. | [0069](decisions/0069-read-only-keys.md) | A `DELETE` to a read-only host never reaches it, in a proxy test and in a real sandbox run. Break checks: guard removed, default flipped, guard applied only when the key is present. A minor changeset that names the breaking change. |
| 7.2 | **Local and private hosts.** Spike first: what relies on `NO_PROXY=localhost` in the sandbox, and whether `curl`, Node `fetch` and Python `requests` reach the host through the proxy. Then `host:port` in `allowHosts`, and `localhost:<port>` forwarded to the host machine. | [0071](decisions/0071-local-and-private-hosts.md) | A task against a server on the host passes, on Docker Desktop and on a Linux engine. Any other port on the host is refused. |
| 7.3 | **Reachability in `doctor`.** One request per API host from a proxy container, with "reachable", "DNS failed" or "connection refused" and a hint each. | [0071](decisions/0071-local-and-private-hosts.md) | Each outcome has a test, and a wrong VPN hostname gets a hint that points at the VPN. |
| 7.4 | **OpenAI-compatible models.** `provider: "openai-compatible"` with `baseURL`, `keyEnv` and a required `price`, for agents and for Shakedown's own calls. Needs approval for one new dependency (`@ai-sdk/openai-compatible`). | [0070](decisions/0070-openai-compatible-models.md) | A check runs end to end against a local Ollama model with no OpenRouter key. Budgets stop runs using the configured price. Break check: price ignored. |
| 7.5 | **Other container engines.** Run `doctor` and one real check on Podman (macOS and Linux). Fix or document the differences. `doctor` names the engine. | [0072](decisions/0072-docker-compatible-engines-only.md) | Getting started lists the tested engines, and says why there's no Docker-free mode. |
| 7.6 | **Walkthrough with real in-house docs.** An AiPrise sandbox key with writes allowed, and a Zluri-style production API kept read-only, both run by the user. Docs: "Checking your own API" in getting started. | — | Both checks finish, the read-only one refuses every write, and the guide matches what the user saw. |

**Order:** 7.1 first, because it makes production-only APIs safe to try at all. 7.2 and 7.3 come before 7.4, because a local model server is itself a local host.

### Not in Phase 7

- **A hosted runner** for people who can't run any container engine. It's a service with its own costs, and it would hold users' API keys. It gets its own phase and ADRs ([ADR 0072](decisions/0072-docker-compatible-engines-only.md) explains the choice).
- **Telling GraphQL queries from mutations.** Read-only is method-based in 7.1. A GraphQL API that needs `POST` for reads allows mutations too, and the docs say so.
- **Docs behind a login.** Both examples publish their docs openly. Private docs need their own design (cookies or a token for the reader, never the sandbox).
