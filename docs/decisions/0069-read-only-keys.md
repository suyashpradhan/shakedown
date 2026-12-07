# 0069. Keys are read-only unless the config allows writes

- Status: proposed
- Date: 2026-12-07
- Builds on: [ADR 0016](0016-handling-secrets.md) (secrets scoped to hosts), [ADR 0018](0018-recording-proxy.md) (the recording proxy), [ADR 0031](0031-proving-generated-tasks.md) (proving tasks)

## Context

A team that wants to check its own API often has no sandbox. Zluri is an example: one host (`api-ext.zluri.com`), a key issued by support, and every call reaches the customer's real tenant. The API has `POST`, `PUT` and `DELETE` on users, applications and workflows.

Today nothing stops an agent from writing:

- The proxy records any method and forwards it. A secret limits *where* a key goes, not *what* it may do.
- The task writer may write a "deactivate this user" task, and proving it (ADR 0031) runs its reference solution against the real API before any agent does.
- The live-key check (ADR 0016) only knows Stripe's prefixes. A Zluri key looks like any other string.

Some APIs do have a separate sandbox. AiPrise runs `api-sandbox.aiprise.com` with its own keys, mock results and no billing. There, writes are the point of the test, and scoping the key to the sandbox host already keeps it away from production.

## Options

1. **Leave it to the user.** Document "use a sandbox key". This fails exactly for the APIs with no sandbox, and an agent following bad docs can do real damage.
2. **Tell the task writer not to write mutating tasks.** It's a prompt, not a guard: an agent can still send a `DELETE` while exploring.
3. **Enforce allowed methods in the proxy, per secret, read-only by default.** The proxy already sees every request and already enforces hosts and ports.
4. **Understand each API's semantics** (GraphQL mutations, RPC-style `POST /search`). This is precise, but there's one parser per API style, and it can be wrong.

## Decision

Option 3, with the prompt from option 2 so that tasks aren't wasted.

```ts
secrets: [
  { env: "ZLURI_API_KEY", hosts: ["api-ext.zluri.com"] },                      // GET, HEAD, OPTIONS only
  { env: "STRIPE_SECRET_KEY", hosts: ["api.stripe.com"], methods: "any" },      // test mode: writes are fine
  { env: "ENTUR_KEY", hosts: ["api.entur.io"], methods: ["GET", "POST"] },     // GraphQL reads use POST
]
```

- `methods` is `"any"` or a list of HTTP methods. The default is `["GET", "HEAD", "OPTIONS"]`.
- **It applies to the host, not only to requests that carry the key.** A `DELETE` without the key would just fail with 401, but a guard that depends on the agent remembering the key is no guard.
- **A refused request is answered by the proxy** with `403` and a plain body that says Shakedown refused it and why. It never reaches the API. The recording marks it, and the run's trajectory shows it, so an agent that tried to write is visible in the report.
- **The task writer is told which hosts are read-only.** Proving runs behind the same proxy, so a mutating task that slips through fails its own proof and is dropped, at the cost of one repair attempt.
- `doctor` prints each secret's hosts and methods, so the user sees "read-only" before a run.

## Consequences

- **A breaking change for configs with secrets.** The Stripe example and any user config that writes must add `methods: "any"`. We're at 0.x, so this ships as a minor version with a changeset that says so. The error for a refused write names the setting to change.
- **GraphQL and RPC-style APIs need `POST`,** and allowing it allows mutations too. The docs say so plainly. Telling a GraphQL query from a mutation is left for a later ADR if users need it (option 4).
- **Read-only narrows what can be checked.** "Create a webhook" can't be tested against a production-only API. That's the honest limit: we can't test writes safely without a sandbox.
- The guard is a safety net, not a permission system. It doesn't stop a `GET` with side effects; an API that changes state on `GET` needs a sandbox.
