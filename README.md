# Shakedown

**Catch docs bugs even when the coding agent succeeds.**

In [one real docs PR](https://github.com/suyashpradhan/shakedown-demo-docs/pull/5#issuecomment-7560149695), all four runs passed. The docs said `variant`, the React component expected `tone`, and the agent read the source to work around the mistake. Shakedown flagged the mismatch. In a [separate experiment](docs/decisions/0078-passes-that-worked-around-the-docs.md), clean passes went from 1/7 to 6/7 with the suggested patch.

Shakedown runs coding agents against your docs in a sandbox. It shows where they got stuck or worked around an error, proposes patches, and retries the tasks to measure the difference.

## Try the recorded demo

With Node.js 22.18 or newer, run the demo from any empty directory. It needs no Docker, project, API key or model spend.

```bash
npx @shakedownhq/shakedown@0.2.0 demo
```

Click **Apply fix** to see the badge turn red. Press Ctrl+C in the terminal to stop the server. For a headless preview, add `--json` to print the recorded results and exit.

## Check your docs

Replace the URL to preview a check for free. Shakedown shows the run count, models, destinations, budget and required keys.

```bash
npx @shakedownhq/shakedown@0.2.0 check https://docs.example.com --dry-run
```

For a real run, start a Docker-compatible engine and get an [OpenRouter key](https://openrouter.ai/keys). Initialize your docs project, copy `.env.example` to `.env` and add the key there.

```bash
npx @shakedownhq/shakedown@0.2.0 init
```

A smoke check tries one task once. It makes paid model calls and uses a $1 default budget. The final call can take you over the budget.

```bash
npx @shakedownhq/shakedown@0.2.0 doctor
npx @shakedownhq/shakedown@0.2.0 check https://docs.example.com --smoke
npx @shakedownhq/shakedown@0.2.0 view
```

Drop `--smoke` for repeated runs, analysis, fixes and experiments. [Getting started](docs/getting-started.md) walks through a full check.

The commands pin [Shakedown 0.2.0](https://www.npmjs.com/package/@shakedownhq/shakedown/v/0.2.0) to match the [GitHub Action example](docs/github-action.md). Use the full scope. Unscoped `npx shakedown` can fetch a different project.

## A full report

![A tour of a real check's report: a score of 0, the finding that agents guessed the wrong host, the run step where one did, the AGENTS.md fix, and its measured lift of +40 points](docs/assets/demo.gif)

<sub>A real check of Entur's journey planner docs with two small models: 0 of 36 runs passed. The AGENTS.md fix Shakedown wrote took one task from 0/10 to 4/10 (+40 points, 95% interval +4 to +69), measured by running the agents again. Shown as its redacted share page. Re-record with [`scripts/record-demo.mjs`](scripts/record-demo.mjs).</sub>

## How it works

1. **Generate tasks** from your docs: realistic requests like "send an email with an attachment using the Node SDK", each with deterministic checks. A task is kept only if its own reference solution passes in the sandbox.
2. **Run real agents** on each task several times, in a throwaway Docker sandbox. Today that's OpenCode, an open-source coding agent, with any OpenRouter model. Every network request goes through a recording proxy, so we see what the agent *did*, not what it *claimed*. The sandbox only ever holds placeholder keys; the proxy swaps in real ones for allowed hosts, over HTTPS only.
3. **Judge** each run: checks in code first, an optional LLM judge only for what code can't verify.
4. **Find root causes:** the step where things went wrong and why (docs gap, stale example, misleading error, SDK bug, missing capability, agent limitation, a broken task, our own sandbox).
5. **Propose fixes** grounded in the exact page or step that caused the failure: a patch to a docs page, an `AGENTS.md`, or a better error message.
6. **Verify fixes:** re-run the agents with the patched page served through the proxy, so you can test a docs change before publishing it, and report the pass-rate lift with a 95% interval.

Agents are non-deterministic. Use repeated runs to measure reliability. A smoke check only tests the setup. Every number it reports is computed in code; models only make judgments.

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
