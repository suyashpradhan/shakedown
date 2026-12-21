# @shakedownhq/cli

## 0.2.0

### Minor Changes

- 62b3a32: Configs can be YAML or JSON as well as TypeScript: `shakedown.config.yaml`, `.yml` or `.json`, validated by the same schema with the same errors. `@shakedownhq/shakedown/config.schema.json` gives editors completion. `shakedown init --format ts|yaml|json` chooses the format; without it, a folder with a `package.json` gets TypeScript and any other gets YAML.
- 0910b95: `doctor` checks that Docker reaches every host a run needs (ADR 0071): agent models, keys' hosts, `allowHosts` and each task's docs and hosts. It runs from a container of the proxy image, so VPN and private DNS problems show up before a run is paid for. Each host that fails is a warning with a hint: the name doesn't resolve (check the spelling or connect the VPN), the port refuses, or nothing answers. Only names are looked up and connections opened: no request is sent and no key is used. The verdict line with warnings is now "Ready, with N warnings above."
- 5178820: `shakedown check <url> --tasks-dir [path]` runs committed tasks against a docs URL, such as a pull request's preview, instead of writing new ones. A GitHub Action, `suyashpradhan/shakedown/action@v0`, does this on docs pull requests and comments with the score, its change from the base branch, why agents failed, and tested fixes.
- c83f059: Servers on your machine and other ports (ADR 0071). `allowHosts` now takes `host:port`, and `localhost:<port>` reaches that port on your machine from the sandbox, through the proxy, and no other port. A model or docs URL on `localhost`, such as Ollama at `localhost:11434`, is reached on its own port, so agents can now run on a local model. Ports must be 1024 or above; on Linux, the local server must listen on all addresses.
- 6b87661: Models from any provider (ADR 0070). A model's `provider` can now be `openai`, `anthropic`, `ollama` or `custom` (any OpenAI- or Anthropic-format server, with `protocol` and `baseURL`), as well as `openrouter`. Every provider but OpenRouter needs a `price` per million tokens, or `"free"`, so spend limits keep working. A new `helperModel` picks the model for Shakedown's own calls; without it they use the first agent model unless that's on OpenRouter, so a team on one provider needs only that provider's key.
  
  Breaking: `MODEL_PROVIDERS` is replaced by `MODEL_PRESETS` and `resolveModel`; `LlmGateway`'s `apiKey` is optional and it takes a `connection`; `RunCheckSessionOptions.modelKey` is replaced by `helper` (see `resolveHelper`); `judge.model` no longer defaults in the schema. A variable can't be both a model's key and listed in `secrets`. Runs and checks record a model's provider, id and price, never its address or key name.
- 3af65a9: Shakedown is now one package to install: `@shakedownhq/shakedown`, with the `shakedown` command and the whole API (`import { createShakedown } from "@shakedownhq/shakedown"`). The other packages are its internal parts. `npx @shakedownhq/cli` still works.
- 86bc438: `shakedown check` reports the tasks it couldn't prove from the docs, under "Tasks the docs couldn't support", with the request the API refused and its error. Before, they were dropped, and a docs mistake bad enough to break the task writer's own solution showed only as "6 of 8 tasks written".
  
  A pass that got a request right only after the API's error said what was missing (a header, an amount in cents) is now a docs-gap finding on the page that covers the endpoint. Its fix is measured on passes that no longer hit the error.
  
  **Scores can rise:** refused requests to `/openapi.json`, `/swagger.json`, `/api-docs`, `/health` or a bare `/api/v1` no longer count as wrong requests. Agents probe these before reading the docs. The check notes the probes as a tip to publish a spec.
  
  `shakedown doctor` says when a missing key is in `.env.local`, which Next.js reads and Shakedown doesn't. `shakedown init` no longer adds `.env` to a `.gitignore` that has `.env*`.
- f526f88: Tasks whose prompts give away what the docs should teach are now shown:
  - `shakedown review` lists the names under the prompt;
  - `shakedown check` prints a warning;
  - the GitHub Action's comment has a collapsed "may not catch a docs change" section.
  
  Committed tasks, which have no `whyDocsNeeded`, are checked against names their own docs pages define. `check.json` has `promptLeaks` per task.
- f50a95f: Keys are read-only by default. A secret's hosts now accept only `GET`, `HEAD` and `OPTIONS` unless the config sets `methods` on it; anything else is refused by the proxy with a 403 that says why, and never reaches the API. **Breaking:** if a key needs to write (a sandbox or test-mode key, like the Stripe example), add `methods: "any"`, or list the methods, e.g. `["GET", "POST"]` for a GraphQL API. `doctor` shows each key's access, and the task writer only writes read tasks for read-only keys. See ADR 0069.
- 1c6f5c6: Toolchain profiles: `sandbox: { profile: "python" }` (or `go`, or `custom` with a `dockerfile` built on Shakedown's base) gives agents that language and read-only access to its package registry. A task can choose its own with `toolchain:`. `shakedown generate` writes tasks for the config's profile. Registries never accept writes, so an agent can install a package but not publish one. Node runs can now always read the npm registry.

### Patch Changes

- 022c269: The dashboard no longer calls runs "failed" that passed after wrong requests. Findings now say "2 of 2 runs passed after wrong requests", and the page opens with the failed and passed runs it explains, each counted once. Compare's "Runs by cause" counts each run once. A computed budget in a stop reason reads "$0.0292", not "$0.029166666666666664".
- b0fd1e0: Explore a recorded docs fix with `shakedown demo` or preview a check with `check <url> --dry-run`, both without Docker or model keys. Use `check <url> --smoke` for one real attempt with a $1 default budget and no judging, analysis, fixes or experiments.
- 14b9873: A run whose API rejected the real key ("401 invalid_api_key", and no request with the key succeeded) is explained by a rule, `rejected_key`: "localhost rejected the real ACME_API_KEY … Check the value of ACME_API_KEY in .env". It used to be blamed on the placeholder the agent sees by design, as "Shakedown's setup".
- Updated dependencies [14b9873]
- Updated dependencies [3d32ddf]
- Updated dependencies [62b3a32]
- Updated dependencies [022c269]
- Updated dependencies [0910b95]
- Updated dependencies [191dece]
- Updated dependencies [5178820]
- Updated dependencies [1d6bcdc]
- Updated dependencies [c83f059]
- Updated dependencies [6b87661]
- Updated dependencies [3af65a9]
- Updated dependencies [86bc438]
- Updated dependencies [c98c6ff]
- Updated dependencies [f526f88]
- Updated dependencies [015514f]
- Updated dependencies [f50a95f]
- Updated dependencies [14b9873]
- Updated dependencies [e61d1a6]
- Updated dependencies [1c6f5c6]
- Updated dependencies [b450399]
- Updated dependencies [b79362a]
  - @shakedownhq/core@0.2.0

## 0.1.1

### Patch Changes

- fa003fd: Say when a check read only one or two docs pages because the start URL was a single page, and name the URL to start from instead. `doctor` no longer says "all checks passed" under a warning; "1 page" instead of "1 pages"; task titles print once; no "Analyzing failures" line when no run failed. The `analyzing` check event now carries `failedRuns`.
- Updated dependencies [fa003fd]
  - @shakedownhq/core@0.1.1

## 0.1.0

### Minor Changes

- First release.

### Patch Changes

- @shakedownhq/core@0.1.0
