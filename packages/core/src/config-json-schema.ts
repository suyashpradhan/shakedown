import { ShakedownConfigSchema } from "@shakedownhq/schemas";
import { z } from "zod";

/**
 * Where editors fetch the config's JSON Schema from (ADR 0074). It's the file
 * `@shakedownhq/shakedown` ships, served by unpkg from npm, for the latest
 * 0.x release. Projects with the package installed can point at
 * `./node_modules/@shakedownhq/shakedown/config.schema.json` instead.
 */
export const CONFIG_SCHEMA_URL = "https://unpkg.com/@shakedownhq/shakedown@0/config.schema.json";

/**
 * The config's JSON Schema, generated from the same zod schema the loader
 * validates with, so editors check YAML and JSON configs by the same rules.
 * It describes what you write (defaults optional), and allows the `$schema`
 * key that editors use to find it.
 */
export function configJsonSchema(): Record<string, unknown> {
  const generated = z.toJSONSchema(ShakedownConfigSchema, { io: "input" }) as Record<
    string,
    unknown
  > & { properties?: Record<string, unknown> };
  const { $schema, ...rest } = generated;
  return {
    $schema,
    $id: CONFIG_SCHEMA_URL,
    title: "Shakedown config",
    description:
      "shakedown.config.yaml or shakedown.config.json. Every field: https://github.com/suyashpradhan/shakedown/blob/main/docs/configuration.md",
    ...rest,
    properties: {
      $schema: { type: "string", description: "The JSON Schema for editor completion." },
      ...rest.properties,
    },
  };
}
