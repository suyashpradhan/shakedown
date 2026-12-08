import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CONFIG_FILE_NAMES, DEFAULT_AGENT_MODEL } from "@shakedownhq/core";
import type { Command } from "commander";
import type { CliContext } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { JSON_OPTION, printJson } from "../json.js";
import { displayPath } from "./run.js";

// `shakedown init [dir]` (ADR 0066): starts a project with a commented config,
// a .env.example, and .gitignore lines for .env and .shakedown/. It never
// overwrites: a file that's there already is left as it is, or only appended to.

export type InitAction = "created" | "updated" | "unchanged";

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

const ENV_EXAMPLE = `# Copy to .env (which git ignores) and fill in. Shakedown reads .env from the
# folder holding shakedown.config.ts. Variables already set in your shell win.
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

/** Writes what's missing in `dir` (created if needed). Never overwrites. */
export function initProject(dir: string): InitResult {
  mkdirSync(dir, { recursive: true });
  const files: InitFile[] = [];

  // The config. Any existing config file, of any accepted name, wins.
  const existing = CONFIG_FILE_NAMES.find((name) => existsSync(join(dir, name)));
  const configName = existing ?? configFileName(dir);
  if (existing === undefined) {
    writeFileSync(join(dir, configName), configTemplate(), { flag: "wx" });
    files.push({ path: configName, action: "created", note: "a commented config to edit" });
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

/** `.mts` when the project's package.json says CommonJS, where `.ts` would load as CommonJS. */
function configFileName(dir: string): string {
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

/** Whether a .gitignore already ignores `entry` (".env" or ".shakedown/"), written the usual ways. */
function ignores(text: string, entry: string): boolean {
  const bare = entry.replace(/\/$/, "");
  const forms = new Set([bare, `${bare}/`, `/${bare}`, `/${bare}/`]);
  return text.split(/\r?\n/).some((line) => forms.has(line.trim()));
}

function withNewline(text: string): string {
  return text.endsWith("\n") ? text : `${text}\n`;
}

export function registerInit(program: Command, ctx: CliContext): void {
  program
    .command("init")
    .description("start a Shakedown project here: a config, .env.example and .gitignore lines")
    .argument("[dir]", "the project folder (default: here)")
    .option(...JSON_OPTION)
    .action((dirArg: string | undefined) => {
      const { io } = ctx;
      const dir = resolve(dirArg ?? ".");
      const result = initProject(dir);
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
        `  3. ${CLI} check <docs URL>  tests your docs; --budget caps the spend (default $5)`,
        "",
        `Getting started: ${DOCS}/getting-started.md`,
      );
      io.stdout(`${lines.join("\n")}\n`);
      ctx.exitCode = ExitCode.Success;
      printJson(ctx, "init", { dir, configPath: result.configPath, files: result.files });
    });
}
