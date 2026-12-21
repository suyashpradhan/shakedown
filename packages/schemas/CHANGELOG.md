# @shakedownhq/schemas

## 0.2.0

### Minor Changes

- c83f059: Servers on your machine and other ports (ADR 0071). `allowHosts` now takes `host:port`, and `localhost:<port>` reaches that port on your machine from the sandbox, through the proxy, and no other port. A model or docs URL on `localhost`, such as Ollama at `localhost:11434`, is reached on its own port, so agents can now run on a local model. Ports must be 1024 or above; on Linux, the local server must listen on all addresses.
- 6b87661: Models from any provider (ADR 0070). A model's `provider` can now be `openai`, `anthropic`, `ollama` or `custom` (any OpenAI- or Anthropic-format server, with `protocol` and `baseURL`), as well as `openrouter`. Every provider but OpenRouter needs a `price` per million tokens, or `"free"`, so spend limits keep working. A new `helperModel` picks the model for Shakedown's own calls; without it they use the first agent model unless that's on OpenRouter, so a team on one provider needs only that provider's key.
  
  Breaking: `MODEL_PROVIDERS` is replaced by `MODEL_PRESETS` and `resolveModel`; `LlmGateway`'s `apiKey` is optional and it takes a `connection`; `RunCheckSessionOptions.modelKey` is replaced by `helper` (see `resolveHelper`); `judge.model` no longer defaults in the schema. A variable can't be both a model's key and listed in `secrets`. Runs and checks record a model's provider, id and price, never its address or key name.
- 86bc438: `shakedown check` reports the tasks it couldn't prove from the docs, under "Tasks the docs couldn't support", with the request the API refused and its error. Before, they were dropped, and a docs mistake bad enough to break the task writer's own solution showed only as "6 of 8 tasks written".
  
  A pass that got a request right only after the API's error said what was missing (a header, an amount in cents) is now a docs-gap finding on the page that covers the endpoint. Its fix is measured on passes that no longer hit the error.
  
  **Scores can rise:** refused requests to `/openapi.json`, `/swagger.json`, `/api-docs`, `/health` or a bare `/api/v1` no longer count as wrong requests. Agents probe these before reading the docs. The check notes the probes as a tip to publish a spec.
  
  `shakedown doctor` says when a missing key is in `.env.local`, which Next.js reads and Shakedown doesn't. `shakedown init` no longer adds `.env` to a `.gitignore` that has `.env*`.
- f526f88: Tasks whose prompts give away what the docs should teach are now shown:
  - `shakedown review` lists the names under the prompt;
  - `shakedown check` prints a warning;
  - the GitHub Action's comment has a collapsed "may not catch a docs change" section.
  
  Committed tasks, which have no `whyDocsNeeded`, are checked against names their own docs pages define. `check.json` has `promptLeaks` per task.
- 015514f: Generated task prompts no longer name what the docs should teach. The task writer is told not to name anything it lists in `whyDocsNeeded`. A prompt that still names a code-shaped one (such as `showZero`) goes back to the model once, and what remains is recorded as `promptLeaks` in `generation.json`. A leaky task that already passed validation is never dropped for this.
- f50a95f: Keys are read-only by default. A secret's hosts now accept only `GET`, `HEAD` and `OPTIONS` unless the config sets `methods` on it; anything else is refused by the proxy with a 403 that says why, and never reaches the API. **Breaking:** if a key needs to write (a sandbox or test-mode key, like the Stripe example), add `methods: "any"`, or list the methods, e.g. `["GET", "POST"]` for a GraphQL API. `doctor` shows each key's access, and the task writer only writes read tasks for read-only keys. See ADR 0069.
- 1c6f5c6: Toolchain profiles: `sandbox: { profile: "python" }` (or `go`, or `custom` with a `dockerfile` built on Shakedown's base) gives agents that language and read-only access to its package registry. A task can choose its own with `toolchain:`. `shakedown generate` writes tasks for the config's profile. Registries never accept writes, so an agent can install a package but not publish one. Node runs can now always read the npm registry.
- b450399: Passes that worked around wrong docs now count half in the Shakedown Score, and become a `docs_contradict_code` finding on the page (ADR 0078). A run is flagged when its agent read a docs page, then the installed package's source, then said the docs and the code differ. **Scores can drop with no docs change** for checks with such runs: before, they counted as full passes. The PR comment lists them under "Docs that contradict the code", and the Action's report artifact now holds every run, redacted like a share.

### Patch Changes

- 1d6bcdc: An API on your machine works with its key (ADR 0071). The proxy swaps a key scoped to `localhost` in over plain `http`, since those requests never leave the machine. Tasks may point at docs served on this machine (`http://localhost:4010/docs`). `doctor` no longer warns about `localhost:443` for a key scoped to `localhost`. New example: `examples/in-house-api`, a team directory API with its own docs and key, checked with writes allowed and read-only.
- b79362a: A `docs_contradict_code` finding is titled with the agent's quote that names the most code, and a quote that only announces the difference ("Two things differ from the docs:") now runs on into the names that follow. Share bundles, and the runs in the Action's artifact, leave out package registries' response bodies (`omitted.registryBodies`): on a demo check, 19 MB became 1.2 MB, with no emails left to redact.

## 0.1.1

No changes in this release.

## 0.1.0

No changes in this release.
