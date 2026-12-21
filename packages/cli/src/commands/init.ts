import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CONFIG_FILE_NAMES, CONFIG_SCHEMA_URL, DEFAULT_AGENT_MODEL } from "@shakedownhq/core";
import { type Command, Option } from "commander";
import type { CliContext } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { JSON_OPTION, printJson } from "../json.js";
import { displayPath } from "./run.js";

// `shakedown init [dir]` (ADR 0066): starts a project with a commented config,
// a .env.example, and .gitignore lines for .env and .shakedown/. It never
// overwrites: a file that's there already is left as it is, or only appended to.

export type InitAction = "created" | "updated" | "unchanged";

/** The config formats `init` can write (ADR 0074). */
export const CONFIG_FORMATS = ["ts", "yaml", "json"] as const;
export type ConfigFormat = (typeof CONFIG_FORMATS)[number];

export interface InitFile {
  /** Relative to the project folder. */
  path: string;
  action: InitAction;
  /** What was done, or why nothing was. */
  note: string;
}

export interface InitResult {
  dir: string;
  configPath: string;
  files: InitFile[];
}

const DOCS = "https://github.com/suyashpradhan/shakedown/blob/main/docs";

/** The config `init` writes. It must load as it is: a test loads it. */
export function configTemplate(): string {
  return `import type { ShakedownConfigInput } from "@shakedownhq/shakedown";

// Shakedown's settings for this project. Every field is described in
// ${DOCS}/configuration.md
//
// \`import type\` and \`satisfies\` give your editor completion when
// @shakedownhq/shakedown is installed, and Node removes them when the file runs,
// so this file works with \`npx\` too.
export default {
  // The models the agents run on. Each task runs on each model. OpenRouter
  // reaches most models with one key; openai, anthropic, ollama and custom
  // (any OpenAI- or Anthropic-format server) work too, with a price:
  // { provider: "anthropic", id: "…", price: { inputPerMTok: 3, outputPerMTok: 15 } }
  models: [{ provider: "openrouter", id: "${DEFAULT_AGENT_MODEL}" }],

  // Runs per task and model. Agents vary from run to run, so 3 or more gives a pass rate.
  repeats: 3,

  // Spend limits for \`shakedown run\`, in US dollars. \`check\` has its own --budget.
  budget: { maxUsdPerRun: 0.5, maxUsdTotal: 5 },

  // Keys your product's API needs, by environment variable name. Put the values
  // in .env. They never enter the sandbox: the agent sees a placeholder, and the
  // recording proxy swaps in the real value only on requests to these hosts.
  // Those hosts are read-only unless you allow more: agents make real calls,
  // so add methods: "any" only for a sandbox or test-mode key.
  // secrets: [{ env: "EXAMPLE_API_KEY", hosts: ["api.example.com"] }],
} satisfies ShakedownConfigInput;
`;
}

/**
 * The YAML config `init` writes: the same settings and notes as the
 * TypeScript one. Its first line points editors at the JSON Schema.
 */
export function yamlConfigTemplate(): string {
  return `# yaml-language-server: $schema=${CONFIG_SCHEMA_URL}
#
# Shakedown's settings for this project. Every field is described in
# ${DOCS}/configuration.md

# The models the agents run on. Each task runs on each model. OpenRouter
# reaches most models with one key; openai, anthropic, ollama and custom
# (any OpenAI- or Anthropic-format server) work too, with a price:
#   - provider: anthropic
#     id: …
#     price: { inputPerMTok: 3, outputPerMTok: 15 }
models:
  - provider: openrouter
    id: ${DEFAULT_AGENT_MODEL}

# Runs per task and model. Agents vary from run to run, so 3 or more gives a pass rate.
repeats: 3

# Spend limits for \`shakedown run\`, in US dollars. \`check\` has its own --budget.
budget:
  maxUsdPerRun: 0.5
  maxUsdTotal: 5

# Keys your product's API needs, by environment variable name. Put the values
# in .env. They never enter the sandbox: the agent sees a placeholder, and the
# recording proxy swaps in the real value only on requests to these hosts.
# Those hosts are read-only unless you allow more: agents make real calls,
# so add methods: any only for a sandbox or test-mode key.
# secrets:
#   - env: EXAMPLE_API_KEY
#     hosts: [api.example.com]
`;
}

/** The JSON config `init` writes. JSON has no comments: the docs explain each field. */
export function jsonConfigTemplate(): string {
  const config = {
    $schema: CONFIG_SCHEMA_URL,
    models: [{ provider: "openrouter", id: DEFAULT_AGENT_MODEL }],
    repeats: 3,
    budget: { maxUsdPerRun: 0.5, maxUsdTotal: 5 },
  };
  return `${JSON.stringify(config, null, 2)}\n`;
}

const ENV_EXAMPLE = `# Copy to .env (which git ignores) and fill in. Shakedown reads .env from the
# folder holding your Shakedown config. Variables already set in your shell win.
# The values never enter the sandbox.

`;
const ENV_KEY_LINE = `# For the agents, the task writer and the classifier: https://openrouter.ai/keys
# (Another provider's models take its own key, e.g. ANTHROPIC_API_KEY.)
OPENROUTER_API_KEY=
`;

const IGNORED = [".env", ".shakedown/"];
// How to run the CLI in every printed step. `npx shakedown` would fetch a
// different, unscoped package (ADR 0062); this works installed or not.
const CLI = "npx @shakedownhq/shakedown";

/**
 * Writes what's missing in `dir` (created if needed). Never overwrites.
 * `format` defaults to TypeScript in a folder with a package.json, else YAML.
 */
export function initProject(dir: string, format?: ConfigFormat): InitResult {
  mkdirSync(dir, { recursive: true });
  const files: InitFile[] = [];

  // The config. Any existing config file, of any accepted name, wins.
  const existing = CONFIG_FILE_NAMES.find((name) => existsSync(join(dir, name)));
  const chosen = format ?? defaultFormat(dir);
  const configName = existing ?? configFileName(dir, chosen);
  if (existing === undefined) {
    const template = { ts: configTemplate, yaml: yamlConfigTemplate, json: jsonConfigTemplate };
    writeFileSync(join(dir, configName), template[chosen](), { flag: "wx" });
    const note = chosen === "json" ? "a config to edit" : "a commented config to edit";
    files.push({ path: configName, action: "created", note });
  } else {
    files.push({ path: existing, action: "unchanged", note: "a config is here already" });
  }

  // .env.example: create it, or add the key line it's missing.
  const envExample = join(dir, ".env.example");
  if (!existsSync(envExample)) {
    writeFileSync(envExample, `${ENV_EXAMPLE}${ENV_KEY_LINE}`, { flag: "wx" });
    files.push({ path: ".env.example", action: "created", note: "the keys to put in .env" });
  } else {
    const text = readFileSync(envExample, "utf8");
    if (/^\s*OPENROUTER_API_KEY\s*=/m.test(text)) {
      files.push({
        path: ".env.example",
        action: "unchanged",
        note: "it lists OPENROUTER_API_KEY already",
      });
    } else {
      writeFileSync(envExample, `${withNewline(text)}\n${ENV_KEY_LINE}`);
      files.push({ path: ".env.example", action: "updated", note: "added OPENROUTER_API_KEY" });
    }
  }

  // .gitignore: keys and run records must never be committed.
  const gitignore = join(dir, ".gitignore");
  const text = existsSync(gitignore) ? readFileSync(gitignore, "utf8") : "";
  const missing = IGNORED.filter((entry) => !ignores(text, entry));
  if (missing.length === 0) {
    files.push({
      path: ".gitignore",
      action: "unchanged",
      note: "it ignores .env and .shakedown/ already",
    });
  } else {
    const block = `# Shakedown: keys and run records\n${missing.join("\n")}\n`;
    writeFileSync(gitignore, text === "" ? block : `${withNewline(text)}\n${block}`);
    files.push({
      path: ".gitignore",
      action: text === "" ? "created" : "updated",
      note: `ignores ${missing.join(" and ")}`,
    });
  }

  return { dir, configPath: join(dir, configName), files };
}

/** A JavaScript project (it has a package.json) gets TypeScript; any other gets YAML. */
function defaultFormat(dir: string): ConfigFormat {
  return existsSync(join(dir, "package.json")) ? "ts" : "yaml";
}

/**
 * The file name for `format`. For TypeScript, `.mts` when the project's
 * package.json says CommonJS, where `.ts` would load as CommonJS.
 */
function configFileName(dir: string, format: ConfigFormat): string {
  if (format === "yaml") return "shakedown.config.yaml";
  if (format === "json") return "shakedown.config.json";
  const pkg = join(dir, "package.json");
  if (!existsSync(pkg)) return "shakedown.config.ts";
  try {
    const json: unknown = JSON.parse(readFileSync(pkg, "utf8"));
    const type =
      typeof json === "object" && json !== null && "type" in json ? json.type : undefined;
    return type === "commonjs" ? "shakedown.config.mts" : "shakedown.config.ts";
  } catch {
    return "shakedown.config.ts";
  }
}

/**
 * Whether a .gitignore already ignores `entry` (".env" or ".shakedown/"):
 * written plainly (`.env`, `/.env`, `.shakedown/`) or as a prefix pattern
 * such as Next.js's `.env*`. The last line that matches wins, so a later
 * `!.env` un-ignores it, as in git (ADR 0079).
 */
export function ignores(text: string, entry: string): boolean {
  const bare = entry.replace(/\/$/, "");
  let ignored = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const negated = line.startsWith("!");
    const pattern = (negated ? line.slice(1) : line).replace(/^\//, "").replace(/\/$/, "");
    const matches =
      pattern === bare ||
      (pattern.endsWith("*") &&
        !pattern.slice(0, -1).includes("*") &&
        pattern.length > 1 &&
        bare.startsWith(pattern.slice(0, -1)));
    if (matches) ignored = !negated;
  }
  return ignored;
}

function withNewline(text: string): string {
  return text.endsWith("\n") ? text : `${text}\n`;
}

export function registerInit(program: Command, ctx: CliContext): void {
  program
    .command("init")
    .description("start a Shakedown project here: a config, .env.example and .gitignore lines")
    .argument("[dir]", "the project folder (default: here)")
    .addOption(
      new Option(
        "--format <format>",
        "the config's format (default: ts with a package.json, else yaml)",
      ).choices(CONFIG_FORMATS),
    )
    .option(...JSON_OPTION)
    .action((dirArg: string | undefined, options: { format?: ConfigFormat }) => {
      const { io } = ctx;
      const dir = resolve(dirArg ?? ".");
      const result = initProject(dir, options.format);
      const cwd = process.cwd();
      const shown = (path: string) => displayPath(join(dir, path), cwd);
      const verbs: Record<InitAction, string> = {
        created: "Created",
        updated: "Updated",
        unchanged: "Kept   ",
      };
      const lines = result.files.map(
        (file) => `${verbs[file.action]} ${shown(file.path)}: ${file.note}`,
      );
      const inDir = dir === cwd ? "" : `cd ${displayPath(dir, cwd)}, then `;
      lines.push(
        "",
        "Next:",
        `  1. ${inDir}copy .env.example to .env and put your OpenRouter key in it.`,
        `  2. ${CLI} doctor            checks Node, Docker, the config and the key`,
        `  3. ${CLI} check <docs URL> --dry-run  previews the plan at no cost`,
        `  4. ${CLI} check <docs URL> --smoke    tries one task once ($1 default budget)`,
        "",
        `Getting started: ${DOCS}/getting-started.md`,
      );
      io.stdout(`${lines.join("\n")}\n`);
      ctx.exitCode = ExitCode.Success;
      printJson(ctx, "init", { dir, configPath: result.configPath, files: result.files });
    });
}
