// Writes the config's JSON Schema into the public package (ADR 0074), from the
// built core. Run after `pnpm build`: `pnpm config-schema`. A test fails when
// the committed file differs from what this writes.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { configJsonSchema } from "../packages/core/dist/index.js";

const out = join(import.meta.dirname, "..", "packages", "shakedown", "config.schema.json");
writeFileSync(out, `${JSON.stringify(configJsonSchema(), null, 2)}\n`);
// In the repo's own JSON style, so the linter accepts the committed file.
execFileSync("pnpm", ["-s", "biome", "format", "--write", out], { stdio: "inherit" });
console.log(`Wrote ${out}`);
