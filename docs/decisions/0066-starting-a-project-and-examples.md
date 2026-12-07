# 0066. `shakedown init`, two copyable examples, and the pages a new user reads first

- Status: accepted
- Date: 2026-12-07
- Builds on: [ADR 0062](0062-npm-scope.md) (the `@shakedownhq` scope), [ADR 0063](0063-programmatic-api.md) (`createShakedown`), [ADR 0064](0064-packaging-and-pack-test.md) (the pack test)
- How-to: [getting-started.md](../getting-started.md), [cli.md](../cli.md#shakedown-init-dir)

## Context

Until now every instruction assumed a clone of this repository: `pnpm install`, `cp .env.example .env`, `pnpm shakedown`. Someone who finds the package on npm has none of that. They need a config file, somewhere to put their key that git ignores, and `.shakedown/` kept out of their commits, because run records hold the requests their agents made.

What we found:

- **A config can load without `@shakedownhq/core` installed.** Node strips types, so `import type { ShakedownConfigInput }` and `satisfies` disappear before the file runs. A config with a value import would fail under `npx`, where the package lives in npm's cache, not the project.
- **`.ts` follows the project's module type.** In a project whose `package.json` says `"type": "commonjs"`, Node reads `shakedown.config.ts` as CommonJS and the `export default` fails. `.mts` is always an ES module.
- **`npx shakedown` without the scope fetches a different package.** The unscoped name on npm isn't ours ([ADR 0062](0062-npm-scope.md)). Every command we print has to say `npx @shakedownhq/cli`, unless the CLI is installed in the project.
- **The spec's Phase 6 row** asks for example configs, CONTRIBUTING, issue templates and docs pages, with the outcome "installable via `npx`".

## Decision

The user chose:

- a `shakedown init` command, rather than a config to copy by hand;
- two new examples: a library script and a GitHub Actions check;
- the standard community files (CONTRIBUTING, issue forms, a pull request template, SECURITY.md), without a Code of Conduct;
- a docs index plus a getting-started page, as plain markdown.

**`shakedown init [dir]`** (`packages/cli/src/commands/init.ts`) writes up to three things and overwrites nothing:

- `shakedown.config.ts` (or `.mts` in a CommonJS project): the default model, 3 repeats, spend limits of $0.50 a run and $5 in all, and a commented-out `secrets` line. Its only import is `import type`. If a config of any accepted name is already there, it's kept and no second one is written.
- `.env.example` with `OPENROUTER_API_KEY=`, created, or the line appended if the file exists without it.
- `.gitignore` lines for `.env` and `.shakedown/`, only for the ones not already ignored (`x`, `x/`, `/x` and `/x/` all count).

It never reads or writes `.env`: the key is the user's to type. New files are opened with the `wx` flag, so a file that appears between the check and the write isn't overwritten. Running it twice changes nothing. It ends with the next steps, each with the full `npx @shakedownhq/cli` name, and `--json` gives the paths and what happened to each.

**`examples/library/`** is one script, `check-docs.ts`, using `createShakedown().check()`: it prints progress events, stops on Ctrl+C through an `AbortSignal`, writes the report to a file, and sets its exit code from the score (`MIN_SCORE`), so it works as a gate. A ShakedownError exits 2 with its code and hint.

**`examples/github-actions/shakedown.yml`** checks a docs site every Monday and on demand:

- read-only permissions, and the key passed to one step through `env`, never interpolated into the shell;
- a pinned CLI version, and the same action SHAs this repository uses;
- a 90-minute timeout and one run at a time;
- `.shakedown/` uploaded as an artifact even when the check fails, with `include-hidden-files: true` (without it the folder is skipped). Its README warns that artifacts on a public repository can be downloaded by anyone with read access.

**Docs.** `docs/getting-started.md` goes from requirements to the first `view`, with npm and `npx` only. `docs/README.md` lists every page by what the reader wants to do. The issue forms link to it.

**Tests that keep it true:**

- `init.test.ts`: the written config loads through `loadConfig`; a second run changes nothing; existing configs, `.gitignore` entries and `.env` are kept; the CLI output and `--json`, and every printed step names `@shakedownhq/cli`.
- The pack test (`pnpm test:pack`) runs `init` from the packed CLI, then `doctor` in that folder, and runs the library example against the packed `@shakedownhq/core`.
- `api-docs.test.ts` type-checks the library example against the built types.
- `examples.test.ts` treats only folders with a `tasks/` folder as task projects, and lists all four examples.
- `examples-workflow.test.ts` checks the workflow's permissions, triggers, pins, pinned version, `env` use, upload settings and timeout.
- `docs-links.test.ts` checks that every relative link and `#anchor` in the repository's markdown resolves, and that the docs index lists every page in `docs/`.

## Consequences

- A new user's path is `npx @shakedownhq/cli init`, then `.env`, `doctor`, `check`, `view`, and every step is tested on the packed packages.
- The config `init` writes is the one the pack test loads, so a change to the config schema that breaks it fails CI.
- The workflow example pins `SHAKEDOWN_VERSION: 0.1.0`. It has to be bumped by hand after a release; the test only checks it's an exact version.
- SECURITY.md points to GitHub's private vulnerability reporting, which has to be turned on in the repository's settings, and promises a reply within 7 days.
- A broken link in any markdown file now fails the tests, including in old decision records.

## Alternatives considered

- **No `init`; copy a config from the docs.** Fewer moving parts, but the `.gitignore` lines are the part people skip, and they're what keeps keys and run records out of commits.
- **An interactive `init` that asks for the model and key.** Asking for the key would put it in terminal history or our process; the defaults are good enough to start, and the config is commented.
- **Writing `.env` with an empty key.** It would sit beside `.env.example` and be easy to commit before `.gitignore` is checked. Copying it is one command.
- **A docs site generator.** Chosen against at the start of Phase 6: GitHub renders the markdown, and there's nothing to deploy.
- **A Code of Conduct.** Left out by the user's choice for now; it can be added when there are contributors.
