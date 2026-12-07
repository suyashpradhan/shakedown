# 0064. Test the packages as npm users get them

- Status: accepted
- Date: 2026-12-07
- Builds on: [ADR 0062](0062-npm-scope.md) (package names), [ADR 0063](0063-programmatic-api.md) (the library)

## Context

Every test so far runs inside the workspace. There, `@shakedownhq/core` resolves to `packages/core` through a pnpm link, every file on disk is visible, and `workspace:*` versions work. A user who runs `npx @shakedownhq/cli` gets none of that. They get four tarballs from the registry, holding only what each package's `files` list lets through.

Packing the packages with `pnpm pack` and installing them with npm into an empty folder found five problems:

- **Test helpers would ship.** `files` left out `*.test.*` but not `*.test-helpers.*`, so core would have published its fake OpenRouter server and test fixtures.
- **Test fixtures would ship.** Runner would have published `src/fixtures/`, recorded OpenCode output used only by tests.
- **No README or LICENSE.** npm takes both only from the package's own folder, not the repo root. The npm page would have been blank. Apache-2.0 asks that a copy of the license go with the code.
- **No `homepage`, `bugs`, `keywords` or `repository.directory`.** npm shows these on the package page and uses keywords for search.
- **A Node warning on the user's own config.** A project made with `npm init` has a `package.json` with no `"type"`. When Shakedown loaded a `shakedown.config.ts` that uses `import` in such a project, Node printed a `MODULE_TYPELESS_PACKAGE_JSON` warning telling the user to edit their `package.json`. That is noise about a file we chose to load, so the user shouldn't have to fix it.

The rest worked: the command, `doctor`, `view` serving the dashboard from the installed package, the library, and the runner's Docker image files.

## Decision

- **Fix all five.**
  - The `files` lists now leave out `*.test-helpers.*`, and runner's also leaves out `src/fixtures`.
  - Each package has a short README pointing to the main docs, and a copy of the root LICENSE.
  - The four manifests get the missing fields.
  - Config loading hides that one warning, for that one file only (`importQuietly` in `config.ts`). Every other warning still prints, and a test checks that.
- **A script tests the packed packages: `scripts/pack-test.mjs`.** It runs as `pnpm test:pack` locally and as a CI step on both Node versions. It:
  - packs each package that isn't private, so pnpm swaps `workspace:*` for real versions, as `pnpm publish` does;
  - checks each tarball:
    - it holds the files the package needs (for runner, the Docker image files);
    - it holds no tests, test helpers, fixtures, Python tests, build info, `.env` or `.shakedown/` files;
    - its LICENSE matches the root one exactly;
    - it depends on the other Shakedown packages at its own version;
  - installs the tarballs with npm into an empty project, with no `"type"` in its `package.json`;
  - uses them as a user would:
    - `shakedown --version` and `--help`;
    - `doctor` with a TypeScript config that imports `@shakedownhq/core` (loads, prints no warning, reports the missing key);
    - `createShakedown().check()` with an aborted signal (resolves the library and stops with `ABORTED`);
    - `shakedown view` (serves the dashboard and its script).
- **It needs no Docker, no key and no money.** It does need the npm registry for third-party dependencies.

## Consequences

- **A new file a package needs must be in its `files` list,** and the script should check for it. Otherwise the repo's tests pass and the published package breaks.
- **The LICENSE exists five times.** If the root one changes, the copies must change too; the pack test fails until they do.
- **CI takes about a minute longer,** most of it npm installing third-party dependencies.
- **What it can't show:** that the packages work from the registry itself (trusted publishing and provenance, step 6.4), and anything that needs Docker or a key (`check` end to end).

## Alternatives considered

- **A local registry (Verdaccio).** Publishing to it and installing from it is closer to the real thing. It's one more dependency and a server to run, and an install from packed files exercises the same `files` lists, versions and paths.
- **Package linters (publint, Are the Types Wrong).** They check `exports` and type entry points well. Each is a new dependency, and running the installed package checks the same paths directly. Worth adding if the packages get more entry points.
- **A snapshot of `npm pack --dry-run`.** It catches files that appear or disappear, but every intended change breaks it, and it never runs the code.
