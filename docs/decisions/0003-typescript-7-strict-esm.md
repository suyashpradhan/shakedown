# 0003. TypeScript 7, strict, ESM-only with NodeNext

- Status: accepted
- Date: 2026-12-03

## Context

Every package is TypeScript. We need a compiler version, a module system, and a strictness level shared through `tsconfig.base.json`. The output runs on Node 22 and is published to npm as `@shakedown-dev/core`.

## Options

**Compiler version**
1. TypeScript 6.0.x: the last JavaScript-based compiler, with the stable programmatic API older tools expect.
2. TypeScript 7.0.x: the native (Go) compiler, `latest` on npm since July 2026. Much faster builds and editor feedback. Supports `tsc -b` (verified with `tsc --help` on 7.0.2).

**Module system**
1. CommonJS: maximum compatibility, but the ecosystem we depend on (Ink, Vite, many modern libraries) is ESM-first.
2. Dual CJS + ESM output: doubles the build matrix and risks the "dual package hazard" (two copies of a module loaded at once).
3. ESM-only with `module`/`moduleResolution: NodeNext`: matches how Node actually loads files. Node 22 can `require()` ESM, so CommonJS consumers aren't locked out.

## Decision

TypeScript **7.0.2**, pinned exactly. **ESM-only**: `"type": "module"` everywhere, and `NodeNext` resolution.

Strictness in `tsconfig.base.json`:

| Option | Why |
|---|---|
| `strict` | Baseline type safety |
| `noUncheckedIndexedAccess` | `arr[0]` is `T \| undefined`. Agent traces, HTTP logs and parsed files are full of arrays and maps we can't trust to be non-empty |
| `noImplicitOverride`, `noFallthroughCasesInSwitch` | Catch silent mistakes in class hierarchies (typed errors) and `switch` over discriminated unions (trajectory steps) |
| `verbatimModuleSyntax` + `isolatedModules` | Type-only imports must say `import type`. Output is predictable, and other tools (Vitest, Vite) can compile files one at a time |
| `composite`, `declaration`, `declarationMap` | Required for project references (`tsc -b`) and for go-to-definition into source across packages |
| `types: ["node"]` | Recent TypeScript no longer auto-includes every `@types/*` package, so we list it explicitly |

We don't enable `exactOptionalPropertyTypes`. It fights with zod-inferred types, and it costs more friction than it catches here.

## Consequences

- Relative imports must include the `.js` extension (`import { x } from "./x.js"`), even in `.ts` files. That's how NodeNext mirrors Node's real resolution. It looks odd at first and is correct.
- The dashboard (Vite, browser) will override `module`/`moduleResolution` to `ESNext`/`Bundler` and add DOM libs in its own tsconfig.
- **Risk:** tools that call the TypeScript compiler API (TypeDoc for API docs in Phase 6, possibly others) may not support TypeScript 7 yet. When we add one, we check its supported versions. If needed, we install `typescript@6` under an alias just for that tool, or move the whole repo back to 6.0. This ADR would then be superseded.
