# Configuration

Shakedown reads `shakedown.config.ts` from the folder you run it in. `shakedown.config.mts`, `.js` and `.mjs` also work. If there is more than one, Shakedown stops rather than guess; `--config <path>` (arriving with the first command that reads config) picks one explicitly.

```ts
import { defineConfig } from "@shakedownhq/core";

export default defineConfig({
  models: [{ provider: "openrouter", id: "anthropic/claude-sonnet-5.5" }],
  repeats: 3,
  secrets: [{ env: "STRIPE_SECRET_KEY", hosts: ["api.stripe.com"], methods: "any" }],
});
```

`defineConfig` returns its argument unchanged. It exists so your editor autocompletes fields and flags typos.

## Fields

| Field | Default | Meaning |
|---|---|---|
| `models` | required | One or more `{ provider, id }`. Provider: `openrouter`. Every task runs against every model |
| `agents` | `["opencode"]` | Coding agents to run. Only `opencode` so far |
| `repeats` | `1` | Runs per task × agent × model, 1–20. Agents are nondeterministic; 3 or more gives a meaningful pass rate |
| `tasksDir` | `"tasks"` | Folder of task folders, relative to the config file |
| `outDir` | `".shakedown"` | Where run artifacts go, relative to the config file. Add it to `.gitignore` |
| `budget.maxUsdPerRun` | `2` | Stops a run when its model cost reaches this (US dollars). The run ends `aborted` and counts as incomplete. `check` and `verify` use the smaller of this and their own budget ([ADR 0046](decisions/0046-step-and-spend-limits-per-run.md)) |
| `budget.maxUsdTotal` | `10` | No new runs start once total cost reaches this. Runs already going finish, so with `--concurrency` above 1 the total can go a little over |
| `allowHosts` | `[]` | Extra hosts the sandbox may reach. The model provider and each task's target are allowed already |
| `judge` | off | Turns on the judge for runs that pass their checks: `{ model, maxUsd }`. See [Judge](#judge) |
| `secrets` | `[]` | Keys the product under test needs: `{ env, hosts, methods }`. See below |

Unknown fields are errors, so a typo such as `repeat: 3` fails instead of being ignored. Every problem is reported at once, with its path:

```
error [INVALID_CONFIG]: /path/to/shakedown.config.ts is invalid:
✖ Unrecognized key: "repeat"
✖ Too small: expected array to have >=1 items
  → at models
```

## Judge

Checks decide every verdict. The judge adds what they can't see: whether a pass is genuine, and whether the work meets the task's [rubric](tasks.md#rubric). It reads only runs that passed every check, and can only turn a pass into a fail ([ADR 0032](decisions/0032-judge.md)).

It's off unless the config has this section, because it makes one model call per passing run:

```ts
judge: {},                                                   // the defaults
judge: { model: "anthropic/claude-sonnet-5.5", maxUsd: 2 },  // the same, spelled out
```

| Field | Default | Meaning |
|---|---|---|
| `model` | `"anthropic/claude-sonnet-5.5"` | OpenRouter model id. It uses the agents' `OPENROUTER_API_KEY` |
| `maxUsd` | `2` | The judge's own spend limit for one `shakedown run`, separate from `budget`. Once reached, later passes stand, marked "Not judged" |

Answers are cached in `<outDir>/cache/llm/`, so judging the same evidence again costs nothing. `shakedown run --no-judge` turns the judge off for one run. Its accuracy hasn't been measured against hand-labelled runs yet; read its fails before trusting them.

## TypeScript support

The config runs on Node's built-in type stripping (Node 22.18 or newer): type annotations are removed and the rest runs as JavaScript, with no compiler involved ([ADR 0015](decisions/0015-config-loading-with-node-type-stripping.md)). So:

- Plain types, interfaces, `satisfies` and `as` all work.
- TypeScript features that generate code don't: `enum`, `namespace` with values, constructor parameter properties. Use a union of string literals instead of an enum.
- Type-only imports need the `type` keyword: `import type { ShakedownConfigInput } from "@shakedownhq/core"`.
- If your `package.json` says `"type": "commonjs"`, name the file `shakedown.config.mts`.

## Keys and secrets

The config holds the *names* of environment variables, never their values. Values come from your shell or from a `.env` file next to the config; the shell wins. Copy [`.env.example`](../.env.example) to `.env` to start.

| Variable | When it's needed |
|---|---|
| `OPENROUTER_API_KEY` | Any model with `provider: "openrouter"` |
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
  { env: "ZLURI_API_KEY", hosts: ["api-ext.zluri.com"] },                    // GET, HEAD, OPTIONS only
  { env: "AIPRISE_SANDBOX_KEY", hosts: ["api-sandbox.aiprise.com"], methods: "any" }, // a sandbox: writes are fine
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
- **`doctor` shows it:** `ZLURI_API_KEY is set (from .env), scoped to api-ext.zluri.com, read-only (GET, HEAD, OPTIONS)`.
- **What it can't do:** it goes by method. Allowing `POST` for a GraphQL API allows mutations too, and a `GET` that changes data isn't stopped. For those, use a sandbox key.
