# 0004. Biome for linting and formatting

- Status: accepted
- Date: 2026-12-03

## Context

Four TypeScript packages, plus JSON config and docs. We want one style everywhere, lint rules that enforce our engineering rules (no `any`, typed imports, handled promises), and a check fast enough to run on every save and in CI.

## Options

1. **ESLint + typescript-eslint + Prettier.** The most complete rule set, including type-aware rules such as `no-floating-promises` that use the full TypeScript type checker. Costs: two tools, several plugins, slower runs, and a dependency on the TypeScript JS API (see ADR 0003: TypeScript 7 may not satisfy that yet).
2. **Biome.** One Rust binary that formats and lints JS/TS/JSON (and Markdown, YAML, CSS). Fast, one config file, no plugin tree. Its own type inference is newer and less complete than typescript-eslint's.
3. **oxlint + Prettier.** Fast linting, but still two tools.

## Decision

Biome **2.6.8**, pinned exactly. It was 18 days old when chosen; 2.6.10 was released the same day.

Configuration (`biome.json`):

| Setting | Value | Reason |
|---|---|---|
| Rule preset | `recommended` | A sane baseline maintained by the Biome team |
| `suspicious/noExplicitAny` | error (default: warn) | Engineering rule: no `any` |
| `style/noNonNullAssertion` | error (default: warn) | `x!` silently cancels `noUncheckedIndexedAccess` (ADR 0003) |
| `style/useImportType` | error (default: warn) | Matches `verbatimModuleSyntax` |
| `style/useNodejsImportProtocol` | error (default: info) | `node:fs`, not `fs`: an unambiguous built-in, which can't be shadowed by an npm package |
| `nursery/noFloatingPromises` | error (default: info) | A forgotten `await` on cleanup code leaks Docker containers |
| Indent | 2 spaces, width 100 | pnpm and npm write `package.json` with 2 spaces. Tabs (Biome's default) would reformat it after every `pnpm add` |
| Markdown formatter | off | It pads table columns to equal width, so one cell edit rewrites the whole table and hides the real change in review. The Markdown linter stays on |
| VCS integration | on, uses `.gitignore` | No second ignore list to maintain |

Scripts: `pnpm check` (format + lint + import order, read-only), `pnpm check:fix`, `pnpm lint`, `pnpm format`. CI uses `biome ci .`.

## Consequences

- One fast tool and one config file. The whole repo checks in milliseconds.
- **Known gap, verified on 2.6.8:** `noFloatingPromises` catches un-awaited calls to our own async functions and to `Promise` directly. It does **not** catch promises returned by library functions whose types live in `node_modules`, e.g. a bare `readFile("x")` from `node:fs/promises`, or dockerode calls. Mitigations:
  - Cleanup code paths get integration tests that assert no containers remain.
  - Reviews look for un-awaited library calls.
  - If this bites us, add typescript-eslint with only that one rule, or revisit when Biome's inference improves.
- The rule is in the `nursery` group, so its behavior may change between Biome releases. Upgrades should be deliberate, which is why we pin the exact version.
