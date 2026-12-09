# Roadmap

Phases 0–6 are built and released as 0.1.x ([architecture](architecture.md) has the current picture). This page holds what's planned next. Each step follows the same rule as before: one step at a time, an ADR for each decision, tests (including break checks of every guard) as part of done, and a learning-log entry.

## Phase 7: in-house APIs, any model

**Goal:** a team can check the docs of its own API (one that needs a key, has no sandbox, runs on a private network or the user's machine) with any model it's allowed to use, without Docker Desktop, and without risking its data.

**Why:** the first users with their own APIs will hit these walls before anything else. Two common shapes:

- **An API with a separate sandbox** (its own host, its own keys, no billing). It works today once the key is scoped to the sandbox host.
- **An API that only exists in production,** with `DELETE` on real records. Today nothing stops an agent from writing to a real account.

### Steps

| Step | What | ADR | Done when |
|---|---|---|---|
| 7.1 ✓ | **Read-only keys.** `methods` on each secret, read-only by default. The proxy refuses other methods on those hosts with a clear 403, the recording marks it, the task writer is told, and `doctor` shows it. The Stripe example gets `methods: "any"`. | [0069](decisions/0069-read-only-keys.md) | A `DELETE` to a read-only host never reaches it, in a proxy test and in a real sandbox run. Break checks: guard removed, default flipped, guard applied only when the key is present. A minor changeset that names the breaking change. |
| 7.2 ✓ | **Models from any provider.** Two protocols (OpenAI's and Anthropic's) inside core, presets for `openai`, `anthropic`, `ollama` and `openrouter`, and `custom` with any base URL. `price` is required where the provider doesn't report cost. The same setting covers the agents and Shakedown's own calls. Needs approval for two AI SDK add-ons. | [0070](decisions/0070-models-from-any-provider.md) | A check runs end to end with an Anthropic key and no OpenRouter key, and again through an OpenAI-compatible gateway. Budgets stop runs using the configured price. Break check: price ignored. |
| 7.3 ✓ | **Local and private hosts.** Spike first: what relies on `NO_PROXY=localhost` in the sandbox, and whether `curl`, Node `fetch` and Python `requests` reach the host through the proxy. Then `host:port` in `allowHosts`, and `localhost:<port>` forwarded to the host machine. | [0071](decisions/0071-local-and-private-hosts.md) | A task against a server on the host passes, on Docker Desktop and on a Linux engine. Any other port on the host is refused. A check runs with a local Ollama model. |
| 7.4 ✓ | **Reachability in `doctor`.** One request per API host from a proxy container, with "reachable", "DNS failed" or "connection refused" and a hint each. | [0071](decisions/0071-local-and-private-hosts.md) | Each outcome has a test, and a wrong VPN hostname gets a hint that points at the VPN. |
| 7.5 ✓ | **Other container engines.** Run `doctor` and one real check on Podman (macOS and Linux). Fix or document the differences. `doctor` names the engine. | [0072](decisions/0072-docker-compatible-engines-only.md) | Getting started lists the tested engines, and says why there's no Docker-free mode. |
| 7.6 ✓ | **Walkthrough with an in-house API.** An example API of our own (`examples/in-house-api`), served on this machine with its own docs and key, checked with writes allowed and read-only. The user runs the paid checks. Docs: "Checking your own API" in getting started. | [0071](decisions/0071-local-and-private-hosts.md) | Both configs proven by reference solutions in a real sandbox (free, in the suite). The user's `check` and read-only `run` finish, the read-only one refuses every write, and the guide matches what the user saw. |

**Order:** 7.1 first, because it makes production-only APIs safe to try at all. 7.2 before 7.3, so a hosted model works first. 7.3 then adds local models, because a local model server is itself a local host.

## Phase 8: delivery to any team, any language

**Goal:** a team in any language (Python, Go, JavaScript, React, React Native) installs one thing, configures it in the format its repository already uses, tests docs written for its language, and gets results on every docs pull request.

**Why:** if using Shakedown is awkward, nobody uses it. Today it needs Node, a TypeScript config and the right one of four package names, and it can only test JavaScript and HTTP tasks.

### Steps

| Step | What | ADR | Done when |
|---|---|---|---|
| 8.1 ✓ | **One public package,** `@shakedownhq/shakedown`: the `shakedown` command and the API, re-exported. The other four are marked internal. Docs, README and `init` use the new name. | [0073](decisions/0073-one-public-package.md) | The pack test installs only the new package from tarballs, and runs `check` and `createShakedown` from it. Its first version is published by hand, then its trusted publisher is added. |
| 8.2 ✓ | **YAML and JSON configs,** same schema and errors, plus a published JSON Schema for editor autocomplete. `init --format`. | [0074](decisions/0074-yaml-and-json-config.md) | The same config in all three formats loads to the same object. Two configs in one folder is an error. Break check: a YAML config that skips validation. |
| 8.3 ✓ | **Toolchain profiles.** The base image holds the safety parts. `node` (with its registry), then `python`, then `go`, and `custom` `FROM` our base. The task writer and proving use the task's profile. | [0075](decisions/0075-toolchain-profiles.md) | A Python SDK task and a React component task are each generated, proven and run. A custom image without our base label is refused. A `PUT` to a registry is refused. |
| 8.4 ✓ | **The GitHub Action,** `suyashpradhan/shakedown/action@v0`: runs committed tasks against a preview URL and comments on the pull request with the score change, findings and tested fixes. Fails only if asked. | [0076](decisions/0076-delivery-channels.md) | A demo docs repository shows the comment on a real pull request, updated in place on a second commit. |
| 8.5 ✓ | **The container image,** `ghcr.io/suyashpradhan/shakedown`, released with the packages: Shakedown runs with no Node on the host, through the mounted Docker socket. | [0076](decisions/0076-delivery-channels.md) | `docker run … check <url>` works on Docker Desktop and a Linux engine. Getting started shows it, with the socket's meaning stated plainly. |
| 8.6 ✓ | **Walkthrough as a component-library docs team:** a React library's docs, tasks committed, the Action on a docs pull request that breaks an example, and the fix it suggests. Written up in [the walkthrough](walkthrough-docs-team.md). | — | The regression is caught in the PR comment, and the suggested fix is tested and raises the score. |

**Order:** 8.1 and 8.2 are small and change what every later doc says, so they go first. 8.3 before 8.4, so the Action can run React tasks. 8.5 last: it repackages what already works.

## Phase 9: tasks that make the agent read the docs

**Goal:** a task's prompt describes what the developer wants, not the API that does it, so a docs regression in that API makes the task fail.

**Why:** in the 8.6 walkthrough, renaming a prop in the docs scored 100, because both task prompts named the prop. 13 of the 44 accepted tasks on this machine name something their own `whyDocsNeeded` says only the docs teach ([ADR 0077](decisions/0077-prompts-must-not-name-what-the-docs-teach.md)).

### Steps

| Step | What | ADR | Done when |
|---|---|---|---|
| 9.1 ✓ | **The leak finder.** `findPromptLeaks(prompt, taught)`: names from `whyDocsNeeded` (generated tasks) or from code on the task's `docsPages` (hand-written ones), matched whole-word in the prompt. Plain words count only in backticks. | [0077](decisions/0077-prompts-must-not-name-what-the-docs-teach.md) | Both demo tasks are flagged with the names in the table. The 13 local flags are labelled by hand, and at least 2 in 3 are giveaways (or the rules get stricter first). Break checks: case-insensitive match, plain words counted, partial words matched. |
| 9.2 ✓ | **The writer avoids leaks.** A sharper rule with an example ("a red badge", not "tone danger"). Identifier leaks (not plain words, per 9.1's precision) join the repair prompt's problems once. A leak that survives the repair is recorded in `generation.json`, not dropped. | [0077](decisions/0077-prompts-must-not-name-what-the-docs-teach.md) | A fake-model test: a leaky task is repaired, and a still-leaky one is kept with its leak recorded. Break check: leaks never sent to the repair. |
| 9.3 ✓ | **Leaks shown where people decide.** `shakedown review` lists them under the prompt. `check --tasks-dir` prints them for committed tasks, and the Action's comment has a collapsed "Tasks that may not catch a regression" section. | [0077](decisions/0077-prompts-must-not-name-what-the-docs-teach.md) | Snapshot tests of the review screen, the CLI warning and the comment. A task with no leaks shows nothing. |
| 9.4 ✓ (not caught) | **Proof on the demo.** Rewrite the demo's two tasks without the leaks (checked by 9.1), then redo the `tone` → `variant` docs change on a pull request. Needs paid runs, about $0.30. | — | The PR comment shows the score drop and names the Badge page. The walkthrough tells the corrected story. **Result:** the prompts were rewritten without leaks and still scored 100 on the broken docs. Transcripts show every agent read the package source, noticed it contradicted the docs, and followed the code. Written up in [the walkthrough](walkthrough-docs-team.md#what-it-didnt-catch). |

**Order:** 9.1 first: 9.2 and 9.3 only call it. 9.4 needs the OpenRouter credit topped up; 9.1–9.3 cost nothing to build and test.

## Phase 10: passes that worked around wrong docs

**Goal:** when an agent passes only because it read the library's code instead of believing the wrong docs, Shakedown reports the wrong page, scores it lower, and tests a fix.

**Why:** in the 9.4 proof, the docs renamed a prop and every agent still passed. Each one read the installed package's source, said the docs disagree with it, and followed the code ([ADR 0078](decisions/0078-passes-that-worked-around-the-docs.md)). That's the most common docs change, a rename, and right now it scores 100.

### Steps

| Step | What | ADR | Done when |
|---|---|---|---|
| 10.1 ✓ | **Runs in the Action's artifact,** redacted like shares (ADR 0057). | [0078](decisions/0078-passes-that-worked-around-the-docs.md) | A demo PR's artifact holds each run's transcript, and a test shows a key in a run is redacted before upload. |
| 10.2 ✓ | **The detector,** `workedAround(trajectory)`: a docs read, then a package-source read, then the agent saying the docs and code differ. Returns the quote, the file and the likely page. | [0078](decisions/0078-passes-that-worked-around-the-docs.md) | The 4 demo runs are flagged and the 216 others aren't. A negative control on correct docs (the demo's tasks, 3 repeats, about $0.04) flags nothing. Break checks: no source read needed, statement before the read counts, failed runs' guesses count. |
| 10.3 ✓ | **A finding and the score.** `docs_contradict_code` on passing runs, with the quote and page. A worked-around pass counts 0.5. Shown in the CLI, `check.json`, the Action's comment and the dashboard. | [0078](decisions/0078-passes-that-worked-around-the-docs.md) | Fixture runs give the finding and the lower score. The comment and dashboard show the quote. A changeset names the score change. |
| 10.4 ✓ | **Fixes for it.** The fixer gets the quote and the source excerpt. Its experiment measures the worked-around rate, not the pass rate. | [0078](decisions/0078-passes-that-worked-around-the-docs.md) | A fake-model test patches the page from the quote, and the experiment reports the rate dropping. |
| 10.5 ✓ | **Proof on the demo:** demo PR #5 (`tone` → `variant`) checked again with 10.1–10.4. About $0.30. | — | The PR comment shows the finding on the Badge page, a lower score, and a tested fix that brings the worked-around rate down. The walkthrough tells it. |

**Order:** 10.1 first, so every later CI run keeps its evidence. 10.2's negative control decides whether the rule is safe enough for 10.3 to change scores.

## Not planned yet

- **A hosted runner** for people who can't run any container engine. It's a service with its own costs, and it would hold users' API keys. It gets its own phase and ADRs ([ADR 0072](decisions/0072-docker-compatible-engines-only.md) explains the choice).
- **A standalone binary** (Homebrew, a curl install script). The container image covers "no Node" for now ([ADR 0076](decisions/0076-delivery-channels.md)).
- **Caching packages between runs,** for faster React and Python tasks. It must not leak one run's state into the next ([ADR 0075](decisions/0075-toolchain-profiles.md)).
- **Telling GraphQL queries from mutations.** Read-only is method-based in 7.1. A GraphQL API that needs `POST` for reads allows mutations too, and the docs say so.
- **Catching paraphrased leaks** ("the color option" for `tone`). It needs a model call per task. 9.4 shows whether exact names are enough first ([ADR 0077](decisions/0077-prompts-must-not-name-what-the-docs-teach.md)).
- **Silent workarounds:** an agent that follows the code without saying the docs differ. Catching it needs a model reading passing transcripts. 10.2's precision decides whether that's worth the cost ([ADR 0078](decisions/0078-passes-that-worked-around-the-docs.md)).
- **Docs behind a login.** Both examples publish their docs openly. Private docs need their own design (cookies or a token for the reader, never the sandbox).
