# Learning log

One entry per build step. Each entry covers: what we built, why it exists, how it works, how to test it by hand, what could break, and one interview question with a model answer.

Decisions referenced here are in [`docs/decisions/`](decisions/).

---

## Step 0.1: Workspace root

**Date:** 2026-12-03 · **Branch:** `chore/phase-0-scaffold`
**ADRs:** [0001](decisions/0001-record-architecture-decisions.md), [0002](decisions/0002-pnpm-workspaces-monorepo.md), [0003](decisions/0003-typescript-7-strict-esm.md)

### What we built

| File | Purpose |
|---|---|
| `package.json` | Private workspace root. Pins pnpm (`packageManager`) and Node (`engines`). Holds root dev tools: `typescript@7.0.2`, `@types/node@22.20.7` |
| `pnpm-workspace.yaml` | Declares that every folder in `packages/*` is a workspace package |
| `pnpm-lock.yaml` | Exact resolved versions of every dependency, so installs are reproducible |
| `tsconfig.base.json` | Shared compiler settings every package extends |
| `.nvmrc` | Tells nvm/fnm/volta-style tools to use Node 22 |
| `.gitignore` | Keeps `node_modules`, build output, `.env*` files and `.shakedown/` run data out of git |

No packages exist yet. They arrive in step 0.3.

### Why it exists

Shakedown is four packages (`core`, `runner`, `cli`, `dashboard`) that share one set of schemas. A workspace lets them import each other's source directly while each still keeps its own `package.json`, dependencies and npm identity. The root is the one place that fixes tool versions for everyone: the same Node major, the same pnpm, the same TypeScript. "Works on my machine" then means the same thing on every machine and in CI.

### How it works

**pnpm workspaces.** pnpm reads `pnpm-workspace.yaml` and treats each matching folder as a package. When one package depends on another with `"@shakedown-dev/core": "workspace:*"`, pnpm symlinks the local folder instead of downloading from npm. At publish time, `workspace:*` is rewritten to the real version number.

**Why pnpm instead of npm workspaces.** npm hoists all dependencies into the root `node_modules`. So `packages/cli` could `import "zod"` even if only `core` declares zod. That works locally and then breaks for users after publish. pnpm puts each package's dependencies in its own folder, `node_modules/.pnpm/<name>@<version>/`, and symlinks only *declared* dependencies into that package. Undeclared imports fail immediately on your machine.

**Pinning versions.** `packageManager: "pnpm@12.22.0"` is read by corepack and by pnpm itself. If you run a different pnpm, it switches to 12.22.0 automatically. `engines.node` documents the minimum Node. We chose 22.13 because that's where `util.styleText` respects `NO_COLOR` and non-TTY output, which lets us skip a color library later. I checked this on this machine: output is plain when piped or when `NO_COLOR=1`, and colored with `FORCE_COLOR=1`.

**TypeScript settings that matter most:**

- `module` / `moduleResolution: NodeNext` makes TypeScript resolve imports exactly as Node does at runtime. Consequence: in `.ts` files you write `import { x } from "./x.js"` with a `.js` extension. TypeScript doesn't rewrite paths, and Node needs the extension of the file that will exist after compilation.
- `noUncheckedIndexedAccess` makes `xs[0]` have type `T | undefined`. Most of Shakedown processes untrusted, variable-length data: agent event streams, HTTP logs, scraped docs. This flag makes us handle the empty case.
- `verbatimModuleSyntax` means imports used only as types must be written `import type { ... }`. The compiler then never has to guess what to erase, so other tools (Vitest, Vite) can compile one file at a time and get the same result.
- `composite` + `declaration` + `declarationMap` are needed for `tsc -b` (project references, step 0.3). They also let your editor jump from `cli` code straight into `core`'s `.ts` source instead of a `.d.ts` file.

**The corepack detour.** The usual way to get the right pnpm is `corepack enable`. On this machine, corepack 0.29.4 refused to download pnpm: npm rotated the keys it signs packages with, and that corepack version only knows the old key. The fix that keeps security on is to update corepack or install pnpm directly. Turning signature checks off would "work" but removes a supply-chain check, so we don't do that. For this step I ran the pinned pnpm through `npx pnpm@12.22.0`, which changes nothing global.

### How to test it manually

```bash
npm install -g pnpm
```

```bash
pnpm --version
```

That should print `12.22.0`. pnpm switches to the pinned version even if a newer one is installed globally.

```bash
pnpm install
```

That should print `Already up to date` (or install 4 packages on a fresh clone).

```bash
pnpm exec tsc --version
```

That should print `Version 7.0.2`.

To see `noUncheckedIndexedAccess` do its job, create any `.ts` file in a project that extends `tsconfig.base.json` containing `const s: string = ["a"][0];`. Then `tsc -b` reports `Type 'string | undefined' is not assignable to type 'string'`. I verified this, and a clean ESM build that runs under `node`, in a throwaway project before committing.

### What could break and how we'd notice

| Failure | Symptom | Fix |
|---|---|---|
| Wrong pnpm major on a contributor machine | Lockfile churn in a PR | pnpm self-switches to the pinned version by default (verified: running pnpm 12.26.0 in this repo reports 12.22.0). If someone has turned that off, use the pinned version |
| Node < 22.13 | Later: colors ignore `NO_COLOR`; `engines` warning at install | Use `.nvmrc` |
| A tool needs the TypeScript JS compiler API and doesn't support TS 7 | That tool crashes or refuses to run | See ADR 0003: alias `typescript@6` for that tool, or supersede the ADR |
| Missing `.js` extension in a relative import | `tsc` error `TS2835: Relative import paths need explicit file extensions` | Add `.js` |
| A `.env` gets committed | — | `.gitignore` blocks `.env` and `.env.*`; only `.env.example` is allowed |

### Interview question

**Q: Why pnpm instead of npm or Yarn workspaces for a TypeScript monorepo that publishes to npm?**

**Model answer:** The deciding factor is dependency strictness. npm and classic Yarn hoist everything into a shared root `node_modules`, so a package can import something it never declared. That's a "phantom dependency". It passes local tests and breaks for users once the package is installed on its own from npm. pnpm keeps each package's dependencies in a content-addressed store and symlinks only what that package declares, so those bugs show up on my machine instead of in a user's bug report. Two side benefits: installs are fast, and disk use is low because identical files are stored once and hard-linked. The `workspace:*` protocol links local packages during development, and pnpm rewrites it to real versions on publish. I'd add Turborepo only when build orchestration across many packages gets slow, which isn't the case with four.

---

## Step 0.2: Biome (lint + format)

**Date:** 2026-12-03 · **Branch:** `chore/phase-0-scaffold`
**ADR:** [0004](decisions/0004-biome-lint-and-format.md)

### What we built

- `biome.json`: formatter, linter and import sorting for the whole repo.
- Root scripts: `pnpm check` (read-only, what CI enforces), `pnpm check:fix`, `pnpm lint`, `pnpm format`.
- Dev dependency: `@biomejs/biome@2.6.8`, pinned exactly.

### Why it exists

The engineering rules for this project include "TypeScript strict, no `any`". The compiler enforces strictness, but it doesn't forbid `any` or `x!`, and it doesn't care about import style or formatting. A linter turns those rules from intentions into failing checks. A formatter removes style debates and noise from code review: every diff shows only real changes.

### How it works

**One binary, three jobs.** `biome check` runs the formatter (would this file be printed differently?), the linter (does code break a rule?) and "assist" actions (are imports sorted?). It parses each file once and runs everything on the same syntax tree. That's why it checks the repo in a few milliseconds, where ESLint + Prettier would parse each file twice in JavaScript.

**Presets plus overrides.** `"preset": "recommended"` turns on Biome's curated rules at their default severity. We then raise a few to `error`, because a warning that doesn't fail CI is a warning people learn to ignore:

- `noExplicitAny`: `any` turns off type checking for everything it touches.
- `noNonNullAssertion`: `xs[0]!` tells the compiler "trust me", which undoes `noUncheckedIndexedAccess`. Handle the `undefined` case instead (`xs[0] ?? fallback`, or a guard that throws a typed error).
- `useImportType`: type-only imports must be written `import type`, which `verbatimModuleSyntax` requires anyway. Biome can auto-fix this.
- `useNodejsImportProtocol`: `node:fs` instead of `fs`. The prefix guarantees the built-in module, never an npm package that happens to share the name.
- `noFloatingPromises`: flags a promise that nobody awaits, returns or catches. In Shakedown, a forgotten `await container.remove()` means leaked containers on the user's machine.

**What the floating-promise rule can't see.** TypeScript itself doesn't check for un-awaited promises. Biome does it with its own, newer type inference, and that inference doesn't read library type definitions in `node_modules`. I tested it: it flags an un-awaited call to our own `async function` and to `Promise.resolve()`, but not to `readFile()` from `node:fs/promises`. So it covers our own code, not dockerode or Node built-ins. Tests and review cover the rest (ADR 0004).

**Two config choices that avoid future noise:**

- **2-space indent instead of Biome's default tabs.** pnpm rewrites `package.json` with 2 spaces every time we add a dependency. With tabs, every `pnpm add` would produce a formatting diff, and `pnpm check` would fail until someone ran the formatter.
- **Markdown formatting off.** Biome 2.6 formats Markdown and pads table columns to equal width. In docs full of tables, changing one cell would re-pad every row, and the review diff would hide the actual change.

### How to test it manually

```bash
pnpm check
```

That should end with `No fixes applied.` and no errors. To see the rules fire, create a scratch file in the repo root:

```ts
import fs from "fs";
export const f = (x: any, xs: string[]) => xs[0]!;
```

Run `pnpm check` again. You should see `useNodejsImportProtocol`, `noExplicitAny`, `noNonNullAssertion` and an unused-parameter error. Delete the file afterwards. `pnpm check:fix` repairs the auto-fixable ones; it won't touch `any` or `!`, because those need a human decision.

### What could break and how we'd notice

| Failure | Symptom | Fix |
|---|---|---|
| Someone adds a dependency and the formatter disagrees with pnpm's output | `pnpm check` fails on `package.json` | Shouldn't happen with 2 spaces. If it does, run `pnpm check:fix` |
| An un-awaited library promise slips through | A leak or an unhandled rejection at runtime, not at lint time | Integration tests on cleanup; review; see ADR 0004 |
| A Biome upgrade changes a `nursery` rule | New errors after upgrading | Upgrade deliberately (pinned version) and read the changelog |
| Editor formats differently from CI | Changes appear on save that CI rejects | Install the Biome editor extension; it reads the same `biome.json` |

### Interview question

**Q: You chose Biome over ESLint + Prettier. What did you give up, and how did you compensate?**

**Model answer:** I gave up rule breadth, mainly type-aware rules. typescript-eslint uses the real TypeScript type checker, so its `no-floating-promises` sees the return types of every library. Biome uses its own lighter inference, and I verified that its rule misses promises from `node_modules` types like `fs/promises`. In return I got one tool, one config, and checks that run in milliseconds. It also avoids depending on the TypeScript JS API, which matters because we're on the native TypeScript 7 compiler. I compensated where the gap hurts most: resource cleanup has integration tests that assert no Docker containers remain after normal exit, errors and Ctrl+C. And if a real bug slips through, I can add typescript-eslint for that single rule without giving up Biome for everything else.
