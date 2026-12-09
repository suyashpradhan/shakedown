---
"@shakedownhq/shakedown": minor
"@shakedownhq/core": minor
"@shakedownhq/cli": minor
---

Configs can be YAML or JSON as well as TypeScript: `shakedown.config.yaml`, `.yml` or `.json`, validated by the same schema with the same errors. `@shakedownhq/shakedown/config.schema.json` gives editors completion. `shakedown init --format ts|yaml|json` chooses the format; without it, a folder with a `package.json` gets TypeScript and any other gets YAML.
