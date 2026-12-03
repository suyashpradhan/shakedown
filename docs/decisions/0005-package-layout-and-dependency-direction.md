# 0005. Package layout and dependency direction

- Status: accepted
- Date: 2026-12-03
- Changes: the original spec placed "Schemas" inside `core`. Approved by the project owner on 2026-12-03.

## Context

The spec had four packages and put the schemas (`Task`, `Run`, `TrajectoryStep`, `Report`, …) inside `core`. Two requirements then conflict:

1. `core` starts runs, so `core` depends on `runner`.
2. `runner`'s agent adapters turn each agent's events into `TrajectoryStep`, a `core` type, so `runner` depends on `core`.

That's a cycle. TypeScript project references refuse cycles (`TS6202`), and a cycle between published npm packages is fragile anyway.

There's also a third consumer. The dashboard, and later the hosted share pages in a separate private repo, need the report types in a **browser**. Importing them from `core` would pull Node and Docker code into a browser bundle.

## Options

1. **A separate `schemas` package.** zod schemas and inferred types only, with no Node APIs. Every other package depends on it.
2. **Dependency inversion inside four packages.** `runner` depends on `core`; `core` defines a `RunExecutor` interface; the CLI passes a runner into `core`. The cost: `createShakedown()` can't work without an executor being passed in, and the dashboard still imports types from a Node package.
3. **Runner returns raw output.** `runner` returns raw event lines and logs; `core` holds the adapters' parsing. Each agent's logic is then split across two packages.

## Decision

Option 1. Five packages:

```
schemas  ◄── runner ◄── core ◄── cli
   ▲                      
   └────────── dashboard (Phase 4)
```

| Package | npm | Depends on | May use Node APIs |
|---|---|---|---|
| `@shakedown-dev/schemas` | public | (zod, from Phase 1) | **No.** Its tsconfig sets `types: []`, so `node:*` imports fail to compile |
| `@shakedown-dev/runner` | public | schemas | Yes |
| `@shakedown-dev/core` | public | schemas, runner | Yes. Re-exports everything from `schemas` |
| `@shakedown-dev/cli` | public, `bin: shakedown` | core | Yes |
| `@shakedown-dev/dashboard` | private, bundled into the CLI | schemas | No (browser) |

Users install and import only `@shakedown-dev/core`. `schemas` and `runner` are published because `core` depends on them, but they aren't documented as entry points.

The CLI package is named `@shakedown-dev/cli` for now. Its final npm name is decided before release; that only changes the `name` field.

## Consequences

- No cycles, and the compiler enforces it. Verified: adding a reference from `schemas` to `core` fails with `TS6202`, and importing `@shakedown-dev/core` from `runner` fails with `TS2307`, because pnpm only links declared dependencies.
- The browser-safety rule is enforced by the compiler, not by a code-review convention.
- One more package to version. Changesets (step 0.6) moves them together as a fixed group, so users never see mismatched versions.
- Domain logic that needs Node (reading files, hashing) can't live in `schemas`. Schemas describe data; behavior lives in `core` or `runner`.
