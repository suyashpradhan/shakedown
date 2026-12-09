# Configuration

Shakedown reads its config from the folder you run it in: `shakedown.config.ts`, `.mts`, `.js` or `.mjs`, or `shakedown.config.yaml`, `.yml` or `.json` ([ADR 0074](decisions/0074-yaml-and-json-config.md)). If there is more than one, Shakedown stops rather than guess; `--config <path>` picks one explicitly.

Use whichever format your repository already uses. A JavaScript project might keep TypeScript; a Python or Go repository can use YAML and never touch Node's tooling. All formats are validated by the same schema, with the same errors.

```ts
import { defineConfig } from "@shakedownhq/shakedown";

export default defineConfig({
  models: [{ provider: "openrouter", id: "anthropic/claude-sonnet-5.5" }],
  repeats: 3,
  secrets: [{ env: "STRIPE_SECRET_KEY", hosts: ["api.stripe.com"], methods: "any" }],
});
```

`defineConfig` returns its argument unchanged. It exists so your editor autocompletes fields and flags typos.

The same config in YAML:

```yaml
# yaml-language-server: $schema=https://unpkg.com/@shakedownhq/shakedown@0/config.schema.json
models:
  - provider: openrouter
    id: anthropic/claude-sonnet-5.5
repeats: 3
secrets:
  - env: STRIPE_SECRET_KEY
    hosts: [api.stripe.com]
    methods: any
```

And in JSON:

```json
{
  "$schema": "https://unpkg.com/@shakedownhq/shakedown@0/config.schema.json",
  "models": [{ "provider": "openrouter", "id": "anthropic/claude-sonnet-5.5" }],
  "repeats": 3,
  "secrets": [{ "env": "STRIPE_SECRET_KEY", "hosts": ["api.stripe.com"], "methods": "any" }]
}
```

### Editor completion for YAML and JSON

`@shakedownhq/shakedown` ships a JSON Schema of the config, `config.schema.json`, generated from the schema Shakedown validates with. The first line of the YAML file above, or the `"$schema"` key in JSON, points editors at it: VS Code (with the YAML extension for YAML) and JetBrains IDEs then complete fields and flag mistakes as you type. The URL serves the file from npm for the latest 0.x release. With the package installed, `./node_modules/@shakedownhq/shakedown/config.schema.json` works offline. Shakedown itself ignores `$schema`.

YAML and JSON configs are read as data, never run, so they can't compute values. A TypeScript config can, for example reading an environment variable.

## Fields

| Field | Default | Meaning |
|---|---|---|
| `models` | required | One or more models the agents run on. Every task runs against every model. See [Models](#models) |
| `helperModel` | see [Models](#models) | The model Shakedown's own calls use: writing tasks, the judge, the analysis, fixes |
| `agents` | `["opencode"]` | Coding agents to run. Only `opencode` so far |
| `repeats` | `1` | Runs per task × agent × model, 1–20. Agents are nondeterministic; 3 or more gives a meaningful pass rate |
| `tasksDir` | `"tasks"` | Folder of task folders, relative to the config file |
| `outDir` | `".shakedown"` | Where run artifacts go, relative to the config file. Add it to `.gitignore` |
| `budget.maxUsdPerRun` | `2` | Stops a run when its model cost reaches this (US dollars). The run ends `aborted` and counts as incomplete. `check` and `verify` use the smaller of this and their own budget ([ADR 0046](decisions/0046-step-and-spend-limits-per-run.md)) |
| `budget.maxUsdTotal` | `10` | No new runs start once total cost reaches this. Runs already going finish, so with `--concurrency` above 1 the total can go a little over |
| `allowHosts` | `[]` | Extra hosts the sandbox may reach: `api.example.com` for ports 80 and 443, or `host:port`. `localhost:<port>` is your machine. The model's host and each task's target are allowed already. See [Hosts](#hosts) |
| `judge` | off | Turns on the judge for runs that pass their checks: `{ model, maxUsd }`. See [Judge](#judge) |
| `secrets` | `[]` | Keys the product under test needs: `{ env, hosts, methods }`. See below |
| `sandbox` | `{ profile: "node" }` | The toolchain agents get: `node`, `python`, `go`, or `custom` with a `dockerfile`. See [Toolchains](#toolchains) |

Unknown fields are errors, so a typo such as `repeat: 3` fails instead of being ignored. Every problem is reported at once, with its path:

```
error [INVALID_CONFIG]: /path/to/shakedown.config.ts is invalid:
✖ Unrecognized key: "repeat"
✖ Too small: expected array to have >=1 items
  → at models
```

## Models

One install works with any model ([ADR 0070](decisions/0070-models-from-any-provider.md)). Nearly every model server speaks one of two formats, OpenAI's or Anthropic's, so a model is a provider, an id, and a price:

```ts
models: [
  { provider: "openrouter", id: "anthropic/claude-haiku-5.5" },                          // OPENROUTER_API_KEY
  { provider: "anthropic", id: "claude-sonnet-5-5", price: { inputPerMTok: 3, outputPerMTok: 15 } },   // ANTHROPIC_API_KEY
  { provider: "openai", id: "gpt-4.1-mini", price: { inputPerMTok: 0.4, outputPerMTok: 1.6 } },        // OPENAI_API_KEY
  {
    provider: "custom",                     // a company gateway, LiteLLM, vLLM, Azure…
    protocol: "openai",                     // or "anthropic"
    baseURL: "https://llm-gateway.internal.example.com/v1",
    keyEnv: "LLM_GATEWAY_KEY",              // leave out for a server that takes no key
    id: "gpt-4.1-mini",
    price: { inputPerMTok: 0.4, outputPerMTok: 1.6 },
  },
],
helperModel: { provider: "ollama", id: "qwen3-coder", price: "free" },   // http://localhost:11434, no key
```

| Field | Meaning |
|---|---|
| `provider` | `openrouter`, `openai`, `anthropic` or `ollama`, which fill in the address and key name, or `custom` |
| `id` | The provider's model id |
| `price` | US dollars per million tokens, `{ inputPerMTok, outputPerMTok }`, or `"free"`. Required for every provider but OpenRouter, which reports what each call cost. Spend limits are worked out from it, so a wrong price makes a wrong limit |
| `protocol` | `custom` only: `"openai"` (chat completions) or `"anthropic"` (Messages) |
| `baseURL` | Where the protocol's paths begin, often ending `/v1`. Required for `custom`; overrides a preset's address otherwise. No query, fragment or user name: keys go in `keyEnv` |
| `keyEnv` | The variable holding the key. Overrides a preset's key name |

**Shakedown's own calls** (writing tasks, the judge, the analysis, fixes) use `helperModel` when it's set. Without it, they use OpenRouter with a default model per job when the first agent model is on OpenRouter, and otherwise the first agent model itself, so a team on one provider needs only that provider's key. The `--model` flags of `generate`, `analyze`, `fix` and `check` pick another id at the same provider.

**`--models` on `check`** takes ids. An id the config lists keeps its provider and price; any other id is an OpenRouter id, which only works when the config's models are on OpenRouter.

What to know:

- **Each key goes only to its model's host**, like any other key: the agent sees a placeholder, and the proxy swaps in the real value over HTTPS. A gateway on another port, such as `:8443`, is allowed on that port.
- **A model on this machine works for agents too**, such as Ollama at `localhost:11434`: the sandbox reaches it on that port only ([Hosts](#hosts)). Its port must be 1024 or above, and on Linux the server must listen on all addresses.
- **A free model has no spend limit**: only each task's `maxSteps` bounds a run, and `doctor` says so.
- **Local and small models are weak agents.** A low score may say more about the model than about the docs.
- **Runs and checks record the provider, id and price**, never the address or key name, because their files can be shared.
- **One variable is one key.** A model's key can't also be listed in `secrets`. To check a model vendor's own docs, put the same value in a second variable for the tasks.

## Hosts

A run's sandbox has no route out. Everything goes through Shakedown's proxy, which lets through only the hosts a run needs: the model's, each task's docs and `hosts`, and `allowHosts`. A bare hostname means ports 80 and 443. Any other port is named:

```ts
allowHosts: [
  "files.example.com",            // ports 80 and 443
  "api.staging.example.com:8080", // 80, 443 and 8080
  "localhost:3000",               // a server on your machine, port 3000 only
],
```

**`localhost:<port>` means your machine** ([ADR 0071](decisions/0071-local-and-private-hosts.md)). Inside a container `localhost` is the container itself, so Shakedown carries the sandbox's `localhost:3000` (and `127.0.0.1:3000`, `[::1]:3000`) through the proxy to port 3000 on your machine. The agent uses the URL from your docs unchanged, and the request is recorded as `localhost:3000` like any other. Only the ports listed are reachable: every other port on your machine stays out of reach. A task's docs URL or model address on `localhost` is allowed on its own port the same way, with no `allowHosts` entry.

- **The port must be 1024 or above.** The sandbox listens on it for you, and it runs without root.
- **On Linux, the server must listen on all addresses** (`0.0.0.0`), not only `127.0.0.1`: there, containers reach your machine through Docker's bridge. Docker Desktop and OrbStack reach `127.0.0.1` too.
- **Keys are never sent over plain HTTP**, so a local server on `http://` gets the placeholder, and the run records the key as withheld. Use a key the local server doesn't check, or serve it over HTTPS.
- **A task's `hosts` can't name a port.** For a server on your machine, put `localhost:<port>` in `allowHosts`.

`shakedown doctor` tries each of these hosts from Docker before you spend anything, and says if a name doesn't resolve (often a VPN), a port refuses, or nothing answers ([doctor](cli.md#shakedown-doctor)).

## Toolchains

Every run's sandbox has Node.js 22, curl and git. A profile adds a language and lets the agent install packages from that language's registry ([ADR 0075](decisions/0075-toolchain-profiles.md)):

| `sandbox.profile` | Adds | Registry the agent can read |
|---|---|---|
| `node` (default) | npm | `registry.npmjs.org` |
| `python` | Python 3.11, pip, uv | `pypi.org`, `files.pythonhosted.org` |
| `go` | Go 1.27 | `proxy.golang.org`, `sum.golang.org` |
| `custom` | your own Dockerfile | none: list what it needs in `allowHosts` |

```yaml
sandbox:
  profile: python
```

- **A task can choose its own** with `toolchain: go` in its `task.yaml`; otherwise it uses the config's profile. `shakedown generate` writes tasks in the config's profile and records it on each task.
- **Registries are read-only.** They accept `GET`, `HEAD` and `OPTIONS` only, however they were allowed and whatever a key says, so an agent can install a package but never publish one. A refused request is recorded like any other.
- **Each profile's image is built once, on first use,** from Shakedown's base image. The first Python or Go run takes a few minutes longer.

### A custom image

For tools no profile has (a database client, a CLI your docs use), build your own image on Shakedown's:

```yaml
sandbox:
  profile: custom
  dockerfile: sandbox/Dockerfile   # relative to the config file
```

```dockerfile
ARG SHAKEDOWN_BASE
FROM ${SHAKEDOWN_BASE}
USER root
RUN apt-get update && apt-get install -y --no-install-recommends postgresql-client
USER node
```

The Dockerfile must start with those two lines. Shakedown passes its base image in `SHAKEDOWN_BASE`, and the base holds what keeps a run safe: the proxy settings, the trust for the run's certificate, and the agent. Shakedown refuses an image built on anything else. The Dockerfile's folder is the build context. The base trusts only the run's certificate, so `RUN` steps that download over HTTPS need their own certificates or a multi-stage build.

## Judge

Checks decide every verdict. The judge adds what they can't see: whether a pass is genuine, and whether the work meets the task's [rubric](tasks.md#rubric). It reads only runs that passed every check, and can only turn a pass into a fail ([ADR 0032](decisions/0032-judge.md)).

It's off unless the config has this section, because it makes one model call per passing run:

```ts
judge: {},                                                   // the defaults
judge: { model: "anthropic/claude-sonnet-5.5", maxUsd: 2 },  // on OpenRouter, the same, spelled out
```

| Field | Default | Meaning |
|---|---|---|
| `model` | the helper model's id, or `"anthropic/claude-sonnet-5.5"` on OpenRouter | A model id at the [helper model](#models)'s provider, with its key |
| `maxUsd` | `2` | The judge's own spend limit for one `shakedown run`, separate from `budget`. Once reached, later passes stand, marked "Not judged" |

Answers are cached in `<outDir>/cache/llm/`, so judging the same evidence again costs nothing. `shakedown run --no-judge` turns the judge off for one run. Its accuracy hasn't been measured against hand-labelled runs yet; read its fails before trusting them.

## TypeScript support

The config runs on Node's built-in type stripping (Node 22.18 or newer): type annotations are removed and the rest runs as JavaScript, with no compiler involved ([ADR 0015](decisions/0015-config-loading-with-node-type-stripping.md)). So:

- Plain types, interfaces, `satisfies` and `as` all work.
- TypeScript features that generate code don't: `enum`, `namespace` with values, constructor parameter properties. Use a union of string literals instead of an enum.
- Type-only imports need the `type` keyword: `import type { ShakedownConfigInput } from "@shakedownhq/shakedown"`.
- If your `package.json` says `"type": "commonjs"`, name the file `shakedown.config.mts`.

## Keys and secrets

The config holds the *names* of environment variables, never their values. Values come from your shell or from a `.env` file next to the config; the shell wins. Copy [`.env.example`](../.env.example) to `.env` to start.

| Variable | When it's needed |
|---|---|
| `OPENROUTER_API_KEY` | A model with `provider: "openrouter"`, including Shakedown's own default |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` | A model with that provider |
| a model's `keyEnv` | When set |
| each `secrets[].env` | Always, when listed |

Shakedown reports every missing variable in one message (`MISSING_SECRET`, exit 3). An empty value counts as missing.

How keys are protected ([ADR 0016](decisions/0016-handling-secrets.md)):

- **The sandbox never holds a real key.** The agent sees a placeholder. The recording proxy swaps in the real value, and only on HTTPS requests to that key's `hosts` ([ADR 0027](decisions/0027-keys-only-over-https.md)). An agent tricked into sending the key elsewhere, or using `http://`, sends the placeholder.
- **Keys are read-only unless you say otherwise.** A key's `hosts` accept only `GET`, `HEAD` and `OPTIONS` by default ([ADR 0069](decisions/0069-read-only-keys.md)). See [Read-only keys](#read-only-keys).
- **Live keys are refused.** Agents under test make real API calls, so Stripe keys must be test-mode (`sk_test_…`). `sk_live_`, `rk_live_` and `pk_live_` keys fail with `LIVE_KEY_REFUSED`.
- **Keys don't print.** Inside Shakedown a key is held in a `Secret` object that shows as `[secret NAME]` in logs, errors and JSON. Error messages name variables, never values.

### Read-only keys

Agents under test make real API calls, so a key's hosts accept only reads unless the config allows more:

```ts
secrets: [
  { env: "PROD_API_KEY", hosts: ["api.example.com"] },                              // GET, HEAD, OPTIONS only
  { env: "SANDBOX_API_KEY", hosts: ["api.sandbox.example.com"], methods: "any" }, // a sandbox: writes are fine
  { env: "ENTUR_KEY", hosts: ["api.entur.io"], methods: ["GET", "POST"] },   // GraphQL reads use POST
]
```

| `methods` | Means |
|---|---|
| left out | `["GET", "HEAD", "OPTIONS"]`: read-only |
| `"any"` | Every method. Use it for a sandbox or test-mode key |
| a list | Only these, from `GET`, `HEAD`, `OPTIONS`, `POST`, `PUT`, `PATCH`, `DELETE` |

- **The proxy enforces it, for every request to those hosts,** with the key or without. Anything else gets `403` from the proxy and never reaches the API. The answer tells the agent why, and the recording marks it `blocked` with rule `method`.
- **The task writer is told** which hosts are read-only, so it writes tasks that only read. A task whose own solution tries to write fails when it's proven, and is dropped.
- **Two keys on one host:** the host accepts what either allows.
- **`doctor` shows it:** `PROD_API_KEY is set (from .env), scoped to api.example.com, read-only (GET, HEAD, OPTIONS)`.
- **What it can't do:** it goes by method. Allowing `POST` for a GraphQL API allows mutations too, and a `GET` that changes data isn't stopped. For those, use a sandbox key.
