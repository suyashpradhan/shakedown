# Getting started

## Try it without a key

Node.js 22.18+ is enough for the recorded demo and a preview of your own check. Open the [interactive example](../README.md#try-the-recorded-demo), then press Ctrl+C to stop it before running the second command.

```bash
npx @shakedownhq/shakedown@0.2.0 demo
npx @shakedownhq/shakedown@0.2.0 check https://docs.example.com --dry-run
```

## What you need for a real check

- **Node.js 22.18 or newer.** `node --version` shows yours.
- **Docker, or an engine that works like it, running.** Agents run in a throwaway Linux container behind a recording proxy. See [container engines](#container-engines) for the ones we've tested.
- **An [OpenRouter](https://openrouter.ai/keys) key, with some credit.** The agents, the task writer, the classifier and the fixer all call models through it.

**What it costs.** A real check uses a budget (`--budget`, default $5). A model call in progress can take the total over budget. [cli.md](cli.md#shakedown-check-url) says how it's split between writing tasks, the agents, the analysis, the fixes and the experiments. What a check costs depends on your docs and the model. For scale: the [Open-Meteo example](../examples/open-meteo/)'s 3 tasks, run twice each by Claude Haiku 5.5, cost $0.0101 for all 6 runs. That's the agents alone, without writing tasks or fixes. Start with `--budget 1` to see what your docs cost.

## 1. Start a project

In an empty folder, or the repository that holds your docs:

```bash
npx @shakedownhq/shakedown@0.2.0 init
```

It writes a commented config, an `.env.example`, and `.gitignore` lines for `.env` and `.shakedown/`. Nothing is overwritten ([cli.md](cli.md#shakedown-init-dir)). The config is `shakedown.config.ts` in a JavaScript project (one with a `package.json`) and `shakedown.config.yaml` anywhere else; `--format ts|yaml|json` chooses ([configuration.md](configuration.md)).

Agents get Node.js by default. If your docs are for Python or Go, set `sandbox: { profile: python }` (or `go`) in the config, so agents can write and run that language and install its packages ([toolchains](configuration.md#toolchains)).

Then copy `.env.example` to `.env` and put your key after `OPENROUTER_API_KEY=`. `.env` stays on your machine. The agent never sees the key: it gets a placeholder, and the recording proxy swaps in the real value only on requests to OpenRouter.

**In a Next.js or Vite project,** keys usually live in `.env.local`. Shakedown reads only `.env` (and your shell), so copy the lines it needs into `.env`; `shakedown doctor` says so when it finds a key in `.env.local`. A `.gitignore` with `.env*` already covers `.env`.

**To type `shakedown` instead of `npx @shakedownhq/shakedown@0.2.0`,** install it in the project:

```bash
npm install --save-dev --save-exact @shakedownhq/shakedown@0.2.0
```

Then `npx shakedown` runs the installed one. Without installing, always use the full name: `npx shakedown` alone would fetch a different package of that name from npm. Shakedown's own messages write commands as `shakedown <command>`, for example `Run a check first: shakedown check <url>`; without installing, type them as `npx @shakedownhq/shakedown@0.2.0 <command>`.

## 2. Check your machine

```bash
npx @shakedownhq/shakedown@0.2.0 doctor
```

It checks Node, Docker, the config and the key, and prints a fix for anything that fails. The first run of anything that uses the sandbox builds two Docker images, which takes a few minutes; `doctor` warns if they aren't built yet. That's expected.

## 3. Check your docs

```bash
npx @shakedownhq/shakedown@0.2.0 check https://docs.example.com --budget 1
```

Use the root of your docs site, not one page of it: only pages at or under the URL you give are read, and only they count as docs an agent read. If very few pages are read, the output says so and names the URL to start from instead. Shakedown then:

1. reads the docs (it follows `llms.txt`, sitemaps, OpenAPI specs and links, and respects `robots.txt`);
2. writes realistic tasks from them, and keeps only those whose own reference solution passes in the sandbox;
3. runs agents on each task several times, recording every request they make;
4. explains each failure: the step where it went wrong, and why;
5. writes fixes for the top 3 findings: edits to your docs, an `AGENTS.md`, or a better error message;
6. measures each fix by running the agents again with the fix in place.

The terminal shows each run as it goes and ends with a summary: the Shakedown Score (0 to 100), what failed and why, and each fix's measured lift. Every step's flags are in [cli.md](cli.md#shakedown-check-url).

## 4. Look at the results

```bash
npx @shakedownhq/shakedown@0.2.0 view
```

It opens a local dashboard on `127.0.0.1`. You'll see:
- the score;
- each task and every run, step by step, with its requests;
- the findings;
- the fixes as patches, with their lift.

Everything is read from `.shakedown/` in this folder. Nothing is uploaded.

## Next

- **Share a report.** `shakedown share --dry-run` writes a redacted copy and says what's in it ([cli.md](cli.md#shakedown-share-checkid)).
- **Write your own tasks.** Generated tasks are a start; hand-written ones test exactly what matters to you ([tasks.md](tasks.md)), and `shakedown run` runs them.
- **Choose models and repeats** in the config ([configuration.md](configuration.md)).
- **Check your own API**, with its key, even one that only runs on your machine: [below](#checking-your-own-api).
- **Check every docs pull request** with the [GitHub Action](github-action.md).
- **Run it every week** in GitHub Actions ([example](../examples/github-actions/)).
- **Call it from code** with `createShakedown().check()` ([api.md](api.md), [example](../examples/library/)).

## Checking your own API

Your API may need a key, may only exist in production, or may run only on your machine. Shakedown handles all three. [`examples/in-house-api`](../examples/in-house-api/) is a complete example to try first.

**1. Add the key to the config, scoped to the API's host.** Put the value in `.env` next to the config (git ignores it):

```ts
secrets: [{ env: "TEAM_API_KEY", hosts: ["api.example.com"] }],
```

The agent gets a placeholder in `TEAM_API_KEY`. The proxy swaps the real value in only on requests to the hosts you list, and the recording keeps the placeholder.

**2. Decide whether agents may write.** A key is read-only by default: the proxy answers any `POST`, `PUT`, `PATCH` or `DELETE` to its hosts with a 403 that says why, and the request never reaches your API. That's the right setting for an API that only exists in production. For a sandbox or a local copy, allow writes:

```ts
secrets: [{ env: "TEAM_API_KEY", hosts: ["api.sandbox.example.com"], methods: "any" }],
```

When the key is read-only, the task writer is told, and it writes reading tasks.

**3. If the API runs on your machine,** name its port, and scope the key to `localhost`:

```ts
allowHosts: ["localhost:4010"],
secrets: [{ env: "TEAM_API_KEY", hosts: ["localhost"], methods: "any" }],
```

The sandbox reaches that port on your machine and no other. Plain `http` is fine: a key is swapped in over `http` only for `localhost`, because those requests never leave your machine. On Linux, the server must listen on `0.0.0.0`, not only `127.0.0.1`.

**4. Run `doctor`.** It shows each key's hosts and whether it's read-only, and tries every host from Docker, so a server that isn't running or a VPN that containers don't use shows up before you spend anything:

```
✓ TEAM_API_KEY is set (from .env), scoped to localhost
✓ Reachable from Docker: openrouter.ai, localhost:4010
```

**5. Check the docs,** wherever they're served, including your machine:

```bash
npx @shakedownhq/shakedown@0.2.0 check http://localhost:4010/docs -n 3 -r 1 --budget 1
```

On the example API this wrote 3 tasks, ran an agent on each, and all 3 passed, for $0.12 in about a minute. Your API's server log shows every call the agents made.

**What read-only looks like.** In the example, an agent asked to add a member tried `POST /v1/members` twice. The proxy answered both with `403 POST is not allowed for localhost, which only accepts GET, HEAD, OPTIONS`, the run failed, and the server's log shows only `GET`s.

**Limits.** The method rule can't tell a GraphQL query from a mutation, or stop a `GET` that changes data. For an API like that, use a sandbox or a test account.

## Without Node: the container image

If you'd rather not install Node, run Shakedown from its image. You need only Docker:

```bash
docker run --rm -it \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v "$PWD:/work" \
  ghcr.io/suyashpradhan/shakedown check https://docs.example.com/
```

- **`-v "$PWD:/work"`** gives it this folder: your config, `.env` and tasks, and where `.shakedown/` is written. Every command works the same, e.g. `… ghcr.io/suyashpradhan/shakedown init` or `… doctor`.
- **`-v /var/run/docker.sock:/var/run/docker.sock` hands the container control of your Docker engine.** Shakedown needs it to start its sandboxes and proxy, next to it on your engine, the same way the `docker` command does. Anything with the socket can start any container, mount any folder of the machine, and so act as root on it. That's the same power the `docker` command already has; only give the socket to an image you trust. Ours is built by the release workflow from the tagged commit, and its provenance is signed: `gh attestation verify oci://ghcr.io/suyashpradhan/shakedown:<version> --owner suyashpradhan` checks it.
- **Pin a version** in scripts, `ghcr.io/suyashpradhan/shakedown:<version>`, rather than the default `latest`. Image versions match the npm package's.
- **On Linux,** files it writes into your folder belong to root. Add `--user "$(id -u):$(id -g)" --group-add "$(stat -c %g /var/run/docker.sock)"` to keep them yours.
- **Docs on your own machine** (`localhost:<port>`): inside the container, `localhost` is the container itself. On Linux add `--network host`. With Docker Desktop, the agents still reach `localhost:<port>` on your Mac, but Shakedown's own first read of the docs doesn't, so serve them on another address, or run Shakedown from npm for local docs.

Other CI systems can run the same command wherever a job can reach a Docker engine. So far it's tested on Docker Desktop (macOS) and on GitHub's Ubuntu runners.

## Container engines

Shakedown runs the `docker` command on your PATH, against whichever engine it points to (the active context, or `DOCKER_HOST`). `doctor` names the engine it found.

| Engine | Tested |
|---|---|
| Docker Desktop (macOS) | Every change, on the maintainer's Mac. |
| Docker Engine (Linux) | Every change, in CI on Ubuntu. |
| Podman 6 (macOS) | By hand, with the `docker` CLI pointed at Podman's socket. All sandbox tests pass. |
| Podman (Linux), Colima, OrbStack, Rancher Desktop | Not yet. They provide the same Docker API, so they should work; please [open an issue](https://github.com/suyashpradhan/shakedown/issues/new/choose) if one doesn't. |

**Podman notes:**
- Shakedown builds its images with Podman's own builder, so no BuildKit container is started.
- If you also have Docker Desktop installed and signed in, the `docker` CLI passes Docker Desktop's Docker Hub login to Podman, and Docker Hub refuses it. The build fails with "incorrect username or password", and the hint names the `podman pull` command that fixes it.
- A new Podman machine has 2 GB of memory. That's enough for one check at a time; give it more (`podman machine set --memory 4096`) if containers are slow to start.

**Why there's no mode without a container engine:** the agent under test is untrusted code following instructions from docs, and the container and proxy are what keep it away from your files and your real keys.

## When something goes wrong

- Run `npx @shakedownhq/shakedown@0.2.0 doctor`. It covers most setup problems.
- Every error has a code and a hint. The codes are listed in [cli.md](cli.md#errors).
- Ctrl+C stops a check; the runs' containers are removed.
- Still stuck? [Open an issue](https://github.com/suyashpradhan/shakedown/issues/new/choose) with the output of `doctor --json`.
