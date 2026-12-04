# 0015. Load `shakedown.config.ts` with Node's type stripping; require Node 22.18

- Status: accepted
- Date: 2026-12-03 (chosen by the project owner)
- Supersedes: the Node minimum in [0002](0002-pnpm-workspaces-monorepo.md) (`>=22.13.0`) and the CI matrix entry in [0010](0010-continuous-integration.md) (`22.13.0`)

## Context

The spec asks for a TypeScript config file, `shakedown.config.ts`, so users get autocompletion and type errors while editing it. Shakedown must run that file. Node can't run TypeScript without help unless it strips the types itself.

From the [Node 22 docs](https://nodejs.org/docs/latest-v22.x/api/typescript.html): type stripping is enabled by default, without an experimental warning, from **v22.18.0**. It replaces type annotations with whitespace and runs the rest. It refuses syntax that needs code generation (`enum`, namespaces with values, parameter properties), ignores `tsconfig.json`, and won't run `.ts` files under `node_modules`. We were on `>=22.13.0`, where `.ts` imports fail.

## Options

1. **Native type stripping, Node `>=22.18.0`.** No dependency. Same behavior as running `node shakedown.config.ts` yourself.
2. **jiti 2.7.0.** Works on any Node 22 and supports all TypeScript syntax. Adds a 1.7 MB dependency and a second TypeScript transpiler with its own bugs and caching.
3. **A JSON or YAML config.** No loader needed, but no autocompletion or type checking for the user, and the spec asks for TypeScript.

## Decision

Option 1, chosen by the project owner. `engines.node` becomes `>=22.18.0` in every package, and the CI matrix tests `22.18.0` and `24`.

The loader imports the file with `import(pathToFileURL(path))` and turns every failure into `INVALID_CONFIG` with a hint for the common cases: unsupported syntax (enums), a CommonJS project (`.mts` fixes it), Node too old.

## Consequences

- Users on Node 22.13–22.17 must upgrade. 22.18.0 was released in July 2025, and 24 is the active LTS line, so this is a small ask before a December 2026 release.
- Config files can't use enums or `tsconfig` paths. Both are unusual in a config file; the error says what to do instead.
- Tests of the loader must run in a real `node` process. Vitest runs `import()` through Vite, which compiles TypeScript itself (we checked: it ran an enum that Node rejects), so in-process tests would pass where users fail.
- If a future config needs full TypeScript, jiti remains a drop-in option behind the same `loadConfig` function.
