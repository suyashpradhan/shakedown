# Getting started

From nothing to your first check of a docs site, with the published package.

## What you need

- **Node.js 22.18 or newer.** `node --version` shows yours.
- **Docker, or an engine that works like it, running.** Agents run in a throwaway Linux container behind a recording proxy. See [container engines](#container-engines) for the ones we've tested.
- **An [OpenRouter](https://openrouter.ai/keys) key, with some credit.** The agents, the task writer, the classifier and the fixer all call models through it.

**What it costs.** Every check has a spend limit, `--budget`, which defaults to $5; [cli.md](cli.md#shakedown-check-url) says how it's split between writing tasks, the agents, the analysis, the fixes and the experiments. What a check costs depends on your docs and the model. For scale: the [Open-Meteo example](../examples/open-meteo/)'s 3 tasks, run twice each by Claude Haiku 5.5, cost $0.0101 for all 6 runs. That's the agents alone, without writing tasks or fixes. Start with `--budget 1` to see what your docs cost.

## 1. Start a project

In an empty folder, or the repository that holds your docs:

```bash
npx @shakedownhq/cli init
```

It writes a commented `shakedown.config.ts`, an `.env.example`, and `.gitignore` lines for `.env` and `.shakedown/`. Nothing is overwritten ([cli.md](cli.md#shakedown-init-dir)).

Then copy `.env.example` to `.env` and put your key after `OPENROUTER_API_KEY=`. `.env` stays on your machine. The agent never sees the key: it gets a placeholder, and the recording proxy swaps in the real value only on requests to OpenRouter.

**To type `shakedown` instead of `npx @shakedownhq/cli`,** install it in the project:

```bash
npm install --save-dev @shakedownhq/cli
```

Then `npx shakedown` runs the installed one. Without installing, always use the full name: `npx shakedown` alone would fetch a different package of that name from npm. Shakedown's own messages write commands as `shakedown <command>`, for example `Run a check first: shakedown check <url>`; without installing, type them as `npx @shakedownhq/cli <command>`.

## 2. Check your machine

```bash
npx @shakedownhq/cli doctor
```

It checks Node, Docker, the config and the key, and prints a fix for anything that fails. The first run of anything that uses the sandbox builds two Docker images, which takes a few minutes; `doctor` warns if they aren't built yet. That's expected.

## 3. Check your docs

```bash
npx @shakedownhq/cli check https://docs.example.com --budget 1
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
npx @shakedownhq/cli view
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
- **Choose models and repeats** in the config ([configuration.md](configuration.md)). If your API needs a key, add it under `secrets`: its value stays out of the sandbox the same way.
- **Run it every week** in GitHub Actions ([example](../examples/github-actions/)).
- **Call it from code** with `createShakedown().check()` ([api.md](api.md), [example](../examples/library/)).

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

- Run `npx @shakedownhq/cli doctor`. It covers most setup problems.
- Every error has a code and a hint. The codes are listed in [cli.md](cli.md#errors).
- Ctrl+C stops a check; the runs' containers are removed.
- Still stuck? [Open an issue](https://github.com/suyashpradhan/shakedown/issues/new/choose) with the output of `doctor --json`.
