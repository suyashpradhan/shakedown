import { existsSync, readFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  type Model,
  parseOrThrow,
  type ShakedownConfig,
  type ShakedownConfigInput,
  ShakedownConfigSchema,
  ShakedownError,
} from "@shakedownhq/schemas";
import { parseDocument } from "yaml";
import { canonicalJson, sha256Hex } from "./hash.js";
import { modelKeys } from "./model-providers.js";

/**
 * File names Shakedown looks for, in the directory it runs from (ADR 0074).
 * Code first, then data. Two of them in one folder is an error, never a pick.
 */
export const CONFIG_FILE_NAMES = [
  "shakedown.config.ts",
  "shakedown.config.mts",
  "shakedown.config.js",
  "shakedown.config.mjs",
  "shakedown.config.yaml",
  "shakedown.config.yml",
  "shakedown.config.json",
] as const;

/** Config files read as data rather than run as code. */
const DATA_EXTENSIONS = new Set([".yaml", ".yml", ".json"]);

/**
 * Typed helper for `shakedown.config.ts`. It returns its argument unchanged;
 * its only job is to give editors autocompletion and type errors.
 *
 *     import { defineConfig } from "@shakedownhq/shakedown";
 *     export default defineConfig({ models: [{ provider: "openrouter", id: "…" }] });
 */
export function defineConfig(config: ShakedownConfigInput): ShakedownConfigInput {
  return config;
}

export interface LoadedConfig {
  /** Absolute path of the config file. */
  path: string;
  /** The validated config, defaults applied, paths as written. */
  config: ShakedownConfig;
  /** `tasksDir` and `outDir` resolved against the config file's folder. */
  paths: { tasksDir: string; outDir: string };
  /**
   * SHA-256 of the validated config. Recorded with every run so results can be
   * matched to the exact settings that produced them. Paths are hashed as
   * written, so the hash is the same on every machine.
   */
  hash: string;
}

/**
 * Finds, runs (or reads) and validates the config file.
 *
 * `.ts` files run through Node's built-in type stripping (Node 22.18+), which
 * removes type annotations without a compiler. TypeScript features that need
 * code generation, such as enums, aren't supported (ADR 0015).
 *
 * `.yaml`, `.yml` and `.json` files are parsed, never run, then validated by
 * the same schema, so every error reads the same whatever the format (ADR 0074).
 *
 * @throws ShakedownError `CONFIG_NOT_FOUND` or `INVALID_CONFIG`
 */
export async function loadConfig(
  options: { cwd?: string; configPath?: string } = {},
): Promise<LoadedConfig> {
  const cwd = options.cwd ?? process.cwd();
  const path = findConfigFile(cwd, options.configPath);
  const exported = DATA_EXTENSIONS.has(extname(path).toLowerCase())
    ? readDataConfig(path)
    : await importConfig(path);
  const config = parseOrThrow(ShakedownConfigSchema, exported, {
    code: "INVALID_CONFIG",
    source: path,
  });
  checkKeyRoles(config, path);
  const dir = dirname(path);
  return {
    path,
    config,
    paths: { tasksDir: resolve(dir, config.tasksDir), outDir: resolve(dir, config.outDir) },
    hash: sha256Hex(canonicalJson(config)),
  };
}

/**
 * The config file if there is one, else Shakedown's defaults as if an empty
 * config sat in `cwd`: tasks in `./tasks`, results in `./.shakedown`, no
 * secrets. A config must name a model, so the defaults use `defaultModel`.
 * Commands that work without a config (`generate`, `check`) use this.
 *
 * @throws ShakedownError `CONFIG_NOT_FOUND` when `configPath` is given and missing, or `INVALID_CONFIG`
 */
export async function loadConfigOrDefaults(options: {
  cwd?: string;
  configPath?: string;
  defaultModel: Model;
}): Promise<LoadedConfig & { fromFile: boolean }> {
  const cwd = options.cwd ?? process.cwd();
  const exists = CONFIG_FILE_NAMES.some((name) => existsSync(join(cwd, name)));
  if (options.configPath !== undefined || exists) {
    const path = options.configPath === undefined ? {} : { configPath: options.configPath };
    return { ...(await loadConfig({ cwd, ...path })), fromFile: true };
  }
  const config = ShakedownConfigSchema.parse({ models: [options.defaultModel] });
  return {
    path: join(cwd, CONFIG_FILE_NAMES[0]),
    config,
    paths: { tasksDir: resolve(cwd, config.tasksDir), outDir: resolve(cwd, config.outDir) },
    hash: sha256Hex(canonicalJson(config)),
    fromFile: false,
  };
}

function findConfigFile(cwd: string, configPath: string | undefined): string {
  if (configPath !== undefined) {
    const path = resolve(cwd, configPath);
    if (!existsSync(path)) {
      throw new ShakedownError("CONFIG_NOT_FOUND", `config file not found: ${path}`, {
        hint: "Check the path given to --config, or leave --config out to use the shakedown.config file here, if there is one.",
      });
    }
    return path;
  }
  const found = CONFIG_FILE_NAMES.map((name) => join(cwd, name)).filter((path) => existsSync(path));
  const [first, ...others] = found;
  if (first === undefined) {
    throw new ShakedownError("CONFIG_NOT_FOUND", `no shakedown.config file in ${cwd}`, {
      hint: "Create one with `shakedown init` (shakedown.config.ts, .yaml or .json), or pass --config <path>.",
    });
  }
  if (others.length > 0) {
    throw new ShakedownError(
      "INVALID_CONFIG",
      `found more than one config file in ${cwd}: ${found.map((path) => path.slice(cwd.length + 1)).join(", ")}`,
      { hint: "Keep one, or choose with --config <path>." },
    );
  }
  return first;
}

/** Config files being imported right now, whose typeless-package warning is dropped. */
const quietUrls = new Set<string>();
let realEmitWarning: typeof process.emitWarning | undefined;

/**
 * Imports `url` without Node's MODULE_TYPELESS_PACKAGE_JSON warning for it.
 * `npm init` writes a package.json with no "type", and a config written with
 * `import` then makes Node print a four-line warning before loading it as an
 * ES module anyway. The warning is about the user's project, not a problem,
 * so it's dropped for this one file during this one import. Every other
 * warning goes through. Imports that overlap share one wrapper, and the real
 * `process.emitWarning` comes back when the last one ends.
 */
export async function importQuietly(url: string): Promise<unknown> {
  if (realEmitWarning === undefined) {
    const original = process.emitWarning;
    realEmitWarning = original;
    const quiet = (warning: string | Error, ...rest: unknown[]): void => {
      const [first, second] = rest;
      const code =
        typeof first === "object" && first !== null && "code" in first ? first.code : second;
      const text = typeof warning === "string" ? warning : warning.message;
      if (code === "MODULE_TYPELESS_PACKAGE_JSON" && [...quietUrls].some((u) => text.includes(u))) {
        return;
      }
      Reflect.apply(original, process, [warning, ...rest]);
    };
    process.emitWarning = quiet as typeof process.emitWarning;
  }
  quietUrls.add(url);
  try {
    return await import(url);
  } finally {
    quietUrls.delete(url);
    if (quietUrls.size === 0 && realEmitWarning !== undefined) {
      process.emitWarning = realEmitWarning;
      realEmitWarning = undefined;
    }
  }
}

/**
 * Reads a YAML or JSON config. JSON is valid YAML, but JSON files go through
 * `JSON.parse`, so a YAML-only feature in a .json file is an error, as editors
 * would say. A top-level `$schema` (for editor completion) is dropped.
 *
 * @throws ShakedownError `INVALID_CONFIG`
 */
export function readDataConfig(path: string): unknown {
  const text = readFileSync(path, "utf8");
  let data: unknown;
  if (extname(path).toLowerCase() === ".json") {
    try {
      data = JSON.parse(text);
    } catch (error) {
      throw new ShakedownError("INVALID_CONFIG", `could not read ${path}: ${messageOf(error)}`, {
        hint: "The file must be valid JSON: double-quoted keys and strings, no comments, no trailing commas.",
        cause: error,
      });
    }
  } else {
    const document = parseDocument(text, { prettyErrors: true, uniqueKeys: true });
    const [first] = document.errors;
    if (first !== undefined) {
      throw new ShakedownError("INVALID_CONFIG", `could not read ${path}: ${first.message}`, {
        hint: "Check the YAML at that line: indent with spaces, and quote values containing `: ` or `#`.",
        cause: first,
      });
    }
    data = document.toJS();
  }
  if (data === null || data === undefined) {
    throw new ShakedownError("INVALID_CONFIG", `${path} is empty`, {
      hint: "A config needs at least models: run `shakedown init --format yaml` for a commented one.",
    });
  }
  if (typeof data === "object" && !Array.isArray(data) && "$schema" in data) {
    const { $schema: _, ...rest } = data as Record<string, unknown>;
    return rest;
  }
  return data;
}

async function importConfig(path: string): Promise<unknown> {
  let module: { default?: unknown };
  try {
    module = (await importQuietly(pathToFileURL(path).href)) as { default?: unknown };
  } catch (error) {
    throw new ShakedownError("INVALID_CONFIG", `could not load ${path}: ${messageOf(error)}`, {
      hint: hintForImportError(error),
      cause: error,
    });
  }
  if (module.default === undefined) {
    throw new ShakedownError("INVALID_CONFIG", `${path} has no default export`, {
      hint: "Export the config as the default: export default defineConfig({ … }).",
    });
  }
  return module.default;
}

function hintForImportError(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX") {
    return "Node runs the config by stripping types, so TypeScript syntax that generates code (enums, namespaces with values, parameter properties) isn't supported. Use a union of string literals instead of an enum.";
  }
  if (code === "ERR_UNKNOWN_FILE_EXTENSION") {
    return "Running a .ts config needs Node 22.18 or newer. Check `node --version`.";
  }
  if (error instanceof SyntaxError && /export|import/.test(error.message)) {
    return 'Node is treating the file as CommonJS. Rename it to shakedown.config.mts, or set "type": "module" in package.json.';
  }
  return undefined;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A variable can't be both a model's key and a product key: the model's host
 * needs every method, a product key is read-only by default (ADR 0069), and
 * one variable has one set of hosts and methods. Checking a model vendor's
 * own docs then needs the same value under a second name.
 *
 * @throws ShakedownError `INVALID_CONFIG`
 */
export function checkKeyRoles(config: ShakedownConfig, source: string): void {
  const models = modelKeys(config);
  for (const spec of config.secrets) {
    if (models.has(spec.env)) {
      throw new ShakedownError(
        "INVALID_CONFIG",
        `${source}: ${spec.env} is a model's key and also listed in secrets`,
        {
          hint: `Give the product's key its own variable, e.g. ${spec.env}_FOR_TASKS, even if the value is the same.`,
        },
      );
    }
  }
}
