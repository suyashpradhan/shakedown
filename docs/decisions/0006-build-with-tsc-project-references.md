# 0006. Build libraries with `tsc -b` and project references, no bundler

- Status: accepted
- Date: 2026-12-03

## Context

`schemas`, `runner`, `core` and `cli` compile from TypeScript to JavaScript plus `.d.ts` type declarations. They must build in dependency order, rebuild quickly after small changes, and publish files that Node 22 can load directly.

## Options

1. **A bundler per package** (tsup, tsdown, unbuild, Rollup). Can produce one file and CJS + ESM output. Adds a tool, its config, and a second way types get generated, often through a separate `.d.ts` bundling step that can drift from `tsc`.
2. **`tsc -b` with project references.** The TypeScript compiler builds each package into `dist/` file by file. The root `tsconfig.json` lists the packages; each package lists what it depends on. `tsc -b` works out the order, and skips packages whose inputs haven't changed, using `*.tsbuildinfo`.
3. **No build: run `.ts` directly** (Node's type stripping, or tsx). Fine for development, but published packages must ship JavaScript and `.d.ts`.

## Decision

Option 2. `pnpm build` runs `tsc -b`, and `pnpm clean` runs `tsc -b --clean`.

- The root `tsconfig.json` has `"files": []` and only references the four library packages. The dashboard is built by Vite in Phase 4 and isn't part of this graph.
- Each package has `rootDir: src`, `outDir: dist`, and `references` that mirror its `package.json` workspace dependencies.
- Each package's `exports` field points to `dist/index.js` and `dist/index.d.ts`. `files` publishes `dist` and `src`: `src` makes the declaration maps work for users, so "go to definition" lands in real source.

## Consequences

- One compiler, and the output matches the source file for file, which makes debugging and stack traces readable.
- Incremental builds: a no-change rebuild takes about 0.1s (measured).
- **Two lists must stay in sync**: `references` in tsconfig and `dependencies` in package.json. If a reference is missing, the build can run in the wrong order and fail on a clean checkout. CI builds from a clean checkout, so it catches this.
- ESM only (ADR 0003), so there's no dual-format output to manage.
- If the CLI later needs a single-file bundle (for faster `npx` start-up), we add a bundler for the CLI only and keep the libraries on `tsc`.
