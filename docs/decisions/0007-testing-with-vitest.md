# 0007. Testing with Vitest: colocated tests, build first, one project per package

- Status: accepted
- Date: 2026-12-03

## Context

Tests are part of "done" for every step. We need a runner that handles TypeScript and ESM, works across five packages, and later runs slow integration tests (Docker, HTTP) separately from fast unit tests. Packages import each other through `dist/` (ADR 0006), so a test in `cli` that imports `core` sees whatever `core` last compiled to.

## Options

**Runner**
1. **Vitest.** ESM- and TypeScript-native, a Jest-compatible API, and a `projects` feature for monorepos. Vitest 5 requires `vite` as a peer dependency; Vite is already in the stack for the dashboard.
2. **`node:test`.** Built into Node, no dependency. But TypeScript needs a loader or type stripping, and it lacks snapshots, good mocking and a monorepo project model.
3. **Jest.** ESM support is still awkward.

**Where tests live**
1. Colocated: `src/foo.test.ts` next to `src/foo.ts`.
2. A separate `test/` folder per package, with its own tsconfig.

**Stale `dist/` for cross-package imports**
1. Build first: `pnpm test` = `tsc -b && vitest run`.
2. A custom `exports` condition (e.g. `"source"`) that points Vitest at `src/` instead of `dist/`.

## Decision

- **Vitest 5.1.1 + Vite 8.3.8**, both pinned exactly. Each was the newest release at least about two weeks old.
- **Colocated tests** (`src/**/*.test.ts`). They're part of each package's `tsc -b` build, so **test code gets type-checked** with the same strict settings as source. Vitest itself only strips types; it doesn't check them.
- **Tests stay out of npm tarballs**: every package's `files` field includes `"!**/*.test.*"`. They're still compiled into `dist/`, which is harmless.
- **Build first.** `pnpm test` runs `tsc -b` (incremental, ~0.1s when nothing changed), then `vitest run`. We chose this over a custom exports condition because it's boring, it has no edge cases, and it means type errors fail `pnpm test`.
- **One Vitest project per package** in the root `vitest.config.ts`, each with an explicit `include: packages/<name>/src/**/*.test.ts`. The explicit include matters: Vitest 5's default `exclude` is only `node_modules` and `.git`, so the compiled `dist/*.test.js` files would otherwise run a second time. Projects group the output by package and allow `pnpm test --project core`.

## Consequences

- `pnpm test` fails on type errors in either source or tests, not only on assertion failures.
- `pnpm test:watch` (plain `vitest`) doesn't rebuild `dist/`. Watching a test in one package while editing another package's source can show stale behavior. Run `pnpm build` (or `tsc -b --watch` in a second terminal) when working across packages.
- `vitest.config.ts` isn't covered by any tsconfig, so `tsc` doesn't check it (Biome still lints it). It's small. If it grows, we add a tiny tsconfig for root config files.
- Integration tests (Docker, network) will get their own Vitest project or naming convention in Phase 1, so `pnpm test` stays fast and doesn't need Docker. That decision goes in its own ADR.
