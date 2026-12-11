# @shakedownhq/core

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
- c98c6ff: Podman is tested (ADR 0072). `doctor` names the product behind the engine, e.g. "(Podman 6.2.1)" or "(Docker Desktop 4.100.1)". On Podman, images build with Podman's own builder instead of a BuildKit container. If Docker Hub refuses the login the `docker` CLI passes to Podman, the error names the `podman pull` command that gets past it.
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

- 14b9873: The spend limit counts model calls in flight. Calls that ran at the same time could each pass the limit: a check with `--budget 0.03` spent $0.148 and reported $0.0575. Now a call that wouldn't fit beside the calls in flight waits for them, the total passes the limit by at most one call, and the error states the whole spend.
- 3d32ddf: When a check's agents spend their share of the budget, the stop message now names the budget you set, such as "the agents' $0.045 share of the $0.05 budget is spent". It also no longer says "Not starting more runs" when the budget runs out on the last run, since there was nothing left to start.
- 022c269: The dashboard no longer calls runs "failed" that passed after wrong requests. Findings now say "2 of 2 runs passed after wrong requests", and the page opens with the failed and passed runs it explains, each counted once. Compare's "Runs by cause" counts each run once. A computed budget in a stop reason reads "$0.0292", not "$0.029166666666666664".
- 191dece: A finding counts each run once. A passing run that hit two API errors fixed on the same docs page was counted twice, so a finding could say "3/2 runs". Its earliest error now leads, and every error is still listed in the finding's root causes.
- 1d6bcdc: An API on your machine works with its key (ADR 0071). The proxy swaps a key scoped to `localhost` in over plain `http`, since those requests never leave the machine. Tasks may point at docs served on this machine (`http://localhost:4010/docs`). `doctor` no longer warns about `localhost:443` for a key scoped to `localhost`. New example: `examples/in-house-api`, a team directory API with its own docs and key, checked with writes allowed and read-only.
- 14b9873: A run whose API rejected the real key ("401 invalid_api_key", and no request with the key succeeded) is explained by a rule, `rejected_key`: "localhost rejected the real ACME_API_KEY … Check the value of ACME_API_KEY in .env". It used to be blamed on the placeholder the agent sees by design, as "Shakedown's setup".
- e61d1a6: A committed task's prompt is no longer flagged for naming a configured secret's variable, such as `ACME_API_KEY`, when the docs' examples use it too. The prompt has to say where the key is, so the warning was on for every task.
- b79362a: A `docs_contradict_code` finding is titled with the agent's quote that names the most code, and a quote that only announces the difference ("Two things differ from the docs:") now runs on into the names that follow. Share bundles, and the runs in the Action's artifact, leave out package registries' response bodies (`omitted.registryBodies`): on a demo check, 19 MB became 1.2 MB, with no emails left to redact.
- Updated dependencies [eb7a6ba]
- Updated dependencies [0910b95]
- Updated dependencies [1d6bcdc]
- Updated dependencies [c83f059]
- Updated dependencies [6b87661]
- Updated dependencies [86bc438]
- Updated dependencies [c98c6ff]
- Updated dependencies [f526f88]
- Updated dependencies [015514f]
- Updated dependencies [f50a95f]
- Updated dependencies [1c6f5c6]
- Updated dependencies [b450399]
- Updated dependencies [b79362a]
  - @shakedownhq/runner@0.2.0
  - @shakedownhq/schemas@0.2.0

## 0.1.1

### Patch Changes

- fa003fd: Say when a check read only one or two docs pages because the start URL was a single page, and name the URL to start from instead. `doctor` no longer says "all checks passed" under a warning; "1 page" instead of "1 pages"; task titles print once; no "Analyzing failures" line when no run failed. The `analyzing` check event now carries `failedRuns`.
- @shakedownhq/runner@0.1.1
  - @shakedownhq/schemas@0.1.1

## 0.1.0

### Patch Changes

- @shakedownhq/runner@0.1.0
  - @shakedownhq/schemas@0.1.0
