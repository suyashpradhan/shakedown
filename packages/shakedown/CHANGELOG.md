# @shakedownhq/shakedown

## 0.2.0

### Minor Changes

- 62b3a32: Configs can be YAML or JSON as well as TypeScript: `shakedown.config.yaml`, `.yml` or `.json`, validated by the same schema with the same errors. `@shakedownhq/shakedown/config.schema.json` gives editors completion. `shakedown init --format ts|yaml|json` chooses the format; without it, a folder with a `package.json` gets TypeScript and any other gets YAML.
- eb7a6ba: A container image, `ghcr.io/suyashpradhan/shakedown`, runs Shakedown with only Docker on the host, through the mounted Docker socket. It's released with each version. Inside the image, an unreachable Docker engine now says to mount the socket.
- 5178820: `shakedown check <url> --tasks-dir [path]` runs committed tasks against a docs URL, such as a pull request's preview, instead of writing new ones. A GitHub Action, `suyashpradhan/shakedown/action@v0`, does this on docs pull requests and comments with the score, its change from the base branch, why agents failed, and tested fixes.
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
- 015514f: Generated task prompts no longer name what the docs should teach. The task writer is told not to name anything it lists in `whyDocsNeeded`. A prompt that still names a code-shaped one (such as `showZero`) goes back to the model once, and what remains is recorded as `promptLeaks` in `generation.json`. A leaky task that already passed validation is never dropped for this.
- 1c6f5c6: Toolchain profiles: `sandbox: { profile: "python" }` (or `go`, or `custom` with a `dockerfile` built on Shakedown's base) gives agents that language and read-only access to its package registry. A task can choose its own with `toolchain:`. `shakedown generate` writes tasks for the config's profile. Registries never accept writes, so an agent can install a package but not publish one. Node runs can now always read the npm registry.
- b450399: Passes that worked around wrong docs now count half in the Shakedown Score, and become a `docs_contradict_code` finding on the page (ADR 0078). A run is flagged when its agent read a docs page, then the installed package's source, then said the docs and the code differ. **Scores can drop with no docs change** for checks with such runs: before, they counted as full passes. The PR comment lists them under "Docs that contradict the code", and the Action's report artifact now holds every run, redacted like a share.

### Patch Changes

- 14b9873: The spend limit counts model calls in flight. Calls that ran at the same time could each pass the limit: a check with `--budget 0.03` spent $0.148 and reported $0.0575. Now a call that wouldn't fit beside the calls in flight waits for them, the total passes the limit by at most one call, and the error states the whole spend.
- 3d32ddf: When a check's agents spend their share of the budget, the stop message now names the budget you set, such as "the agents' $0.045 share of the $0.05 budget is spent". It also no longer says "Not starting more runs" when the budget runs out on the last run, since there was nothing left to start.
- 022c269: The dashboard no longer calls runs "failed" that passed after wrong requests. Findings now say "2 of 2 runs passed after wrong requests", and the page opens with the failed and passed runs it explains, each counted once. Compare's "Runs by cause" counts each run once. A computed budget in a stop reason reads "$0.0292", not "$0.029166666666666664".
- 191dece: A finding counts each run once. A passing run that hit two API errors fixed on the same docs page was counted twice, so a finding could say "3/2 runs". Its earliest error now leads, and every error is still listed in the finding's root causes.
- b0fd1e0: Explore a recorded docs fix with `shakedown demo` or preview a check with `check <url> --dry-run`, both without Docker or model keys. Use `check <url> --smoke` for one real attempt with a $1 default budget and no judging, analysis, fixes or experiments.
- 14b9873: A run whose API rejected the real key ("401 invalid_api_key", and no request with the key succeeded) is explained by a rule, `rejected_key`: "localhost rejected the real ACME_API_KEY … Check the value of ACME_API_KEY in .env". It used to be blamed on the placeholder the agent sees by design, as "Shakedown's setup".
- e61d1a6: A committed task's prompt is no longer flagged for naming a configured secret's variable, such as `ACME_API_KEY`, when the docs' examples use it too. The prompt has to say where the key is, so the warning was on for every task.
- b79362a: A `docs_contradict_code` finding is titled with the agent's quote that names the most code, and a quote that only announces the difference ("Two things differ from the docs:") now runs on into the names that follow. Share bundles, and the runs in the Action's artifact, leave out package registries' response bodies (`omitted.registryBodies`): on a demo check, 19 MB became 1.2 MB, with no emails left to redact.
- Updated dependencies [14b9873]
- Updated dependencies [3d32ddf]
- Updated dependencies [62b3a32]
- Updated dependencies [022c269]
- Updated dependencies [0910b95]
- Updated dependencies [191dece]
- Updated dependencies [b0fd1e0]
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
  - @shakedownhq/cli@0.2.0
