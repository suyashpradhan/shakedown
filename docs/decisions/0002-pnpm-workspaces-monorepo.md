# 0002. pnpm workspaces monorepo

- Status: accepted
- Date: 2026-12-03

## Context

Shakedown has four parts that share types and ship on different schedules: `core` (public npm API), `runner` (Docker, proxy, agent adapters), `cli` (the `shakedown` binary) and `dashboard` (a React app bundled into the CLI). The schemas in `core` are used by all of them. Copying types between repos, or publishing to npm to test a change, would slow every step.

## Options

1. **Separate repositories.** Clean boundaries, but every cross-package change needs a publish or `npm link`.
2. **npm workspaces.** Built into npm, no extra tool. Weaker isolation: packages hoist to the root, so a package can import a dependency it never declared, and that only breaks after publishing.
3. **pnpm workspaces.** A package can see only the dependencies it declares, because pnpm's `node_modules` is strict and symlinked. Installs are fast and disk use is low thanks to a shared content-addressable store. Workspace packages depend on each other with `workspace:*`.
4. **Turborepo or Nx on top.** Task caching and pipelines. Not needed for four packages. We can add Turborepo later without restructuring.

## Decision

pnpm workspaces (option 3), with packages under `packages/*`.

- The pnpm version is pinned in `package.json` via `packageManager` (currently `pnpm@12.22.0`, two weeks old when chosen, so not a day-one release).
- Node is pinned to `>=22.13.0` via `engines`, and `.nvmrc` says `22`. 22.13 is the first 22.x release with `util.styleText` honoring `NO_COLOR` and TTY detection, which we plan to use instead of a color library.
- Exact versions (`-E`) for root dev tools. The lockfile pins everything else.

## Consequences

- A missing dependency declaration fails locally, not after publish.
- Contributors need pnpm. On 2026-12-03 the corepack bundled with Node 22 (0.29.x) failed signature verification for pnpm because its npm signing keys are outdated. Reliable install paths:
  - `npm install -g pnpm` (pnpm then switches itself to the version in `packageManager`), or
  - `npx pnpm@12.22.0 <command>` with no global install.

  We don't disable corepack's signature check (`COREPACK_INTEGRITY_KEYS=0`), because that check is a supply-chain safeguard.
- Revisit Turborepo if `pnpm -r build` becomes slow or ordering becomes fragile.
