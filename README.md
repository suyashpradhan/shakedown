# Shakedown

**Can a coding agent actually succeed with your product, and if not, what exactly should you fix?**

Shakedown sends real coding agents through your docs and APIs, finds out why they fail, proposes a fix, and proves the fix works by running the agents again and measuring the difference.

![A tour of a real check's report: a score of 0, the finding that agents guessed the wrong host, the run step where one did, the AGENTS.md fix, and its measured lift of +40 points](docs/assets/demo.gif)

<sub>A real check of Entur's journey planner docs with two small models: 0 of 36 runs passed. The AGENTS.md fix Shakedown wrote took one task from 0/10 to 4/10 (+40 points, 95% interval +4 to +69), measured by running the agents again. Shown as its redacted share page. Re-record with [`scripts/record-demo.mjs`](scripts/record-demo.mjs).</sub>

> **Status: v0.1.0 isn't on npm yet** (planned for 20 December 2026). Until it is, the commands below fail; run Shakedown from a clone instead ([CONTRIBUTING.md](CONTRIBUTING.md#setting-up), then `pnpm shakedown <command>`).

## The problem

Developers increasingly build with coding agents such as Claude Code, Cursor, Codex and OpenCode. Agents read your docs, pick SDK methods, write code and run it. When the docs are vague, an example is stale, or an error message misleads, the agent doesn't file an issue. It fails quietly, or worse, reports success that didn't happen.

Tools that tell you *that* agents fail exist. Shakedown tells you **why**, **what to change**, and **whether the change actually helped**.

## Quick start

You need Node.js 22.18 or newer, Docker running, and an [OpenRouter](https://openrouter.ai/keys) key with some credit.

```bash
npx @shakedownhq/shakedown init
```

It writes a commented config (`shakedown.config.ts` in a JavaScript project, `shakedown.config.yaml` elsewhere), an `.env.example`, and `.gitignore` lines for `.env` and `.shakedown/`. Copy `.env.example` to `.env` and put your key in it. The key never enters the sandbox: the agent sees a placeholder, and the recording proxy swaps in the real value only on requests to OpenRouter.

```bash
npx @shakedownhq/shakedown doctor
```

```bash
npx @shakedownhq/shakedown check https://docs.example.com --budget 1
```

```bash
npx @shakedownhq/shakedown view
```

`doctor` checks Node, Docker, the config and the key. `check` tests your docs, spending at most `--budget` dollars (default 5); the first run builds two Docker images, which takes a few minutes. `view` opens the report on `127.0.0.1`. Nothing is uploaded.

[Getting started](docs/getting-started.md) walks through it, with what a check costs. Type `npx @shakedownhq/shakedown`, not `npx shakedown`: the unscoped name on npm is a different package. Installing it in your project (`npm install -D @shakedownhq/shakedown`) makes `npx shakedown` work.

## How it works

1. **Generate tasks** from your docs: realistic requests like "send an email with an attachment using the Node SDK", each with deterministic checks. A task is kept only if its own reference solution passes in the sandbox.
2. **Run real agents** on each task several times, in a throwaway Docker sandbox. Today that's OpenCode, an open-source coding agent, with any OpenRouter model. Every network request goes through a recording proxy, so we see what the agent *did*, not what it *claimed*. The sandbox only ever holds placeholder keys; the proxy swaps in real ones for allowed hosts, over HTTPS only.
3. **Judge** each run: checks in code first, an optional LLM judge only for what code can't verify.
4. **Find root causes:** the step where things went wrong and why (docs gap, stale example, misleading error, SDK bug, missing capability, agent limitation, a broken task, our own sandbox).
5. **Propose fixes** grounded in the exact page or step that caused the failure: a patch to a docs page, an `AGENTS.md`, or a better error message.
6. **Verify fixes:** re-run the agents with the patched page served through the proxy, so you can test a docs change before publishing it, and report the pass-rate lift with a 95% interval.

Agents are non-deterministic, so Shakedown always reports rates over repeated runs, never a single pass or fail. Every number it reports is computed in code; models only make judgments.

## What you get

- **The Shakedown Score,** 0 to 100: how often agents succeeded, averaged over tasks, where a pass that needed wrong requests first counts three quarters, and one that worked around wrong docs (the agent read the library's code, said the docs differ, and followed the code) counts half.
- **Findings,** ranked by how many failed runs each explains, each linked to the run steps that show it.
- **Fixes** as patches you can copy, or paste into a GitHub issue.
- **Measured lift** for each fix, with its interval, and whether it holds.
- **A live view in the terminal** while it runs, `--json` on every command for scripts, and a local dashboard (`view`) with every run step by step.

## Beyond the terminal

- **Share a report:** `shakedown share --dry-run` writes a redacted copy, with keys, tokens, emails and local paths replaced, and says what's in it. Uploading needs a share service; none is deployed yet ([cli.md](docs/cli.md#shakedown-share-checkid)).
- **Check every docs pull request** with the [GitHub Action](docs/github-action.md): a comment with the score change, why agents failed, and tested fixes.
- **Check your docs every week** in GitHub Actions ([example](examples/github-actions/)).
- **Call it from code** with `createShakedown().check()` from `@shakedownhq/shakedown`: typed events and an `AbortSignal` ([api.md](docs/api.md), [example](examples/library/)).
- **Write your own tasks** for what matters most to you ([tasks.md](docs/tasks.md), [examples](examples/)).

## Documentation

[docs/README.md](docs/README.md) lists every page by what you want to do. The main ones:

- [Getting started](docs/getting-started.md)
- [Command reference](docs/cli.md)
- [Configuration](docs/configuration.md)
- [Task format](docs/tasks.md)
- [Programmatic API](docs/api.md)
- [Architecture](docs/architecture.md) and [decision records](docs/decisions/)

## Contributing

Bug reports are especially welcome when Shakedown reads a docs site wrongly, writes an unfair task, or explains a failure wrongly. [CONTRIBUTING.md](CONTRIBUTING.md) covers setting up, the commands and the tests. Report security problems privately, as [SECURITY.md](SECURITY.md) describes.

```
packages/
  shakedown/  What you install: the command and the API, re-exported  @shakedownhq/shakedown
  schemas/    Data shapes for every record; browser-safe           internal
  runner/     Docker sandbox, recording proxy, agent adapters      internal
  core/       The programmatic API; everything else                internal
  cli/        The `shakedown` command                              internal
  dashboard/  Local web UI, bundled into the CLI                   private
examples/     Task projects (Open-Meteo, Stripe), a library script, a GitHub Actions workflow
docs/         Guides, reference, decision records, learning log
```

## The name

A *shakedown run* is a new ship's first test voyage, taken to find every problem before it enters real service. Shakedown does that for your docs and APIs: it sends real agents through them before your users' agents do.

## License

[Apache-2.0](LICENSE)
