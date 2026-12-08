# 0074. A config in YAML or JSON, as well as TypeScript

- Status: accepted
- Date: 2026-12-07
- Builds on: [ADR 0015](0015-config-loading-with-node-type-stripping.md) (config loading with Node's type stripping)

## Context

The config is `shakedown.config.ts` (or `.mts`, `.js`, `.mjs`), loaded by Node. That suits JavaScript teams: types, autocomplete, `defineConfig`. A Python, Go or mobile team checking its docs shouldn't have to write TypeScript, and in CI it reads like a foreign file in their repository.

What a config holds is plain data: models, repeats, budgets, hosts, and secret *names*. Nothing in it needs code.

`@shakedownhq/core` already depends on `yaml` (it reads OpenAPI documents), and JSON is built into Node.

## Options

1. **TypeScript only.** Simple, and it excludes most non-JavaScript teams.
2. **Also accept `shakedown.config.yaml`, `.yml` and `.json`,** validated by the same zod schema.
3. **Only YAML or JSON, dropping TypeScript.** It loses types and autocomplete for JavaScript teams, for no gain.

## Decision

Option 2.

```yaml
# shakedown.config.yaml
models:
  - provider: anthropic
    id: claude-sonnet-5-5
    price: { inputPerMTok: 3, outputPerMTok: 15 }
repeats: 3
secrets:
  - env: ZLURI_API_KEY
    hosts: [api-ext.zluri.com]
```

- **Same schema, same errors.** The file is parsed, then validated by `ShakedownConfigSchema`, so every error message and hint is the same whichever format it came from.
- **Search order in a folder:** `.ts`, `.mts`, `.js`, `.mjs`, then `.yaml`, `.yml`, `.json`. Two config files in one folder is an error that names both, rather than a silent pick.
- **A JSON Schema is published with the package**, generated from the zod schema. Editors (VS Code with the YAML extension, JetBrains) then give autocomplete and validation in YAML and JSON too, via `# yaml-language-server: $schema=…` or `"$schema"`.
- **`shakedown init --format yaml|json|ts`.** It picks a default from what it finds: `package.json` means TypeScript, otherwise YAML.
- **No new dependency.** `yaml` is already used, and the JSON Schema comes from zod 4's built-in conversion.

## Consequences

- A team in any language can configure Shakedown in the format its repository already uses.
- YAML has no `defineConfig` and no computed values. A config that needs logic (models chosen from an environment variable, say) uses TypeScript. The docs say so in one line.
- The JSON Schema is part of the public surface: a breaking config change also changes it, and the release notes mention both.

## As built (step 8.2)

- **Loading:** `.yaml`, `.yml` and `.json` join the search list after the code formats. They're read with `readDataConfig` (YAML through the `yaml` package already in `core`, JSON through `JSON.parse`), then go through the same `parseOrThrow(ShakedownConfigSchema)` and key-role check as a TypeScript config. A test loads one config written in all four file types and gets the same object and the same hash, and the same invalid value gives the same error text in each.
- **Data, never code.** A YAML config is parsed with duplicate keys refused, and its result is plain data; YAML tags can't build objects or run anything. Parse errors name the line. An empty file says it's empty. A top-level `$schema` is dropped before validation, so editors can find the schema without Shakedown rejecting the key.
- **The JSON Schema** comes from zod 4's `z.toJSONSchema` (input side, so defaults are optional), with `$schema` allowed and a title. `configJsonSchema()` in `core` builds it; `pnpm config-schema` writes it to `packages/shakedown/config.schema.json`, which is committed and shipped (`@shakedownhq/shakedown/config.schema.json`). A test fails if the committed file differs from what `core` generates, so a schema change can't ship with a stale file.
- **Its URL** is `https://unpkg.com/@shakedownhq/shakedown@0/config.schema.json`: the shipped file, served from npm for the latest 0.x. It works once 0.2.0 is published; until then, or offline, the `node_modules` path works.
- **`init --format ts|yaml|json`.** The default is TypeScript when the folder has a `package.json`, otherwise YAML. The YAML template has the same comments as the TypeScript one and a `yaml-language-server` line; the JSON one has `$schema` and no comments. A test loads all three and gets the same settings.
- **Hints and help text** that named `shakedown.config.ts` now say "your Shakedown config" or "the shakedown.config file".
