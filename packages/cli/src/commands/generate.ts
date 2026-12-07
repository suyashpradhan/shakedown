import { dirname, join, resolve } from "node:path";
import { styleText } from "node:util";
import {
  DEFAULT_GENERATOR_MODEL,
  DEFAULT_MAX_PAGES,
  DEFAULT_TASK_COUNT,
  GENERATION_FILE,
  type Generation,
  type GenerationEvent,
  LlmGateway,
  MAX_CONCURRENCY,
  MAX_MAX_PAGES,
  MAX_TASK_COUNT,
  MODEL_PROVIDERS,
  narrowRead,
  ShakedownError,
} from "@shakedownhq/core";
import type { Command } from "commander";
import type { CliContext } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { plural } from "../format.js";
import { JSON_OPTION, printJson } from "../json.js";
import { displayPath } from "./run.js";

interface GenerateOptions {
  config?: string;
  count?: string;
  maxPages?: string;
  model?: string;
  maxUsd?: string;
  tasksDir?: string;
  concurrency?: string;
}

export const DEFAULT_GENERATE_MAX_USD = 2;

export function registerGenerate(program: Command, ctx: CliContext): void {
  program
    .command("generate")
    .description(
      "read a docs site, write tasks from it, and keep those whose reference solution passes in the sandbox",
    )
    .argument("<url>", "the docs site's root, e.g. https://resend.com/docs")
    .option("-c, --config <path>", "config file to use (default: shakedown.config.ts here, if any)")
    .option(
      "-n, --count <n>",
      `tasks to aim for, 1 to ${MAX_TASK_COUNT}`,
      String(DEFAULT_TASK_COUNT),
    )
    .option(
      "--max-pages <n>",
      `docs pages to read, 1 to ${MAX_MAX_PAGES}`,
      String(DEFAULT_MAX_PAGES),
    )
    .option("-m, --model <id>", "OpenRouter model that writes the tasks", DEFAULT_GENERATOR_MODEL)
    .option(
      "--max-usd <usd>",
      "stop calling the model once it has cost this much",
      String(DEFAULT_GENERATE_MAX_USD),
    )
    .option(
      "--tasks-dir <path>",
      "where to write tasks (default: the config's tasksDir, or ./tasks)",
    )
    .option("-j, --concurrency <n>", `sandbox runs at the same time, 1 to ${MAX_CONCURRENCY}`, "2")
    .option(...JSON_OPTION)
    .action(async (url: string, options: GenerateOptions) => {
      const { deps, io } = ctx;
      const color = io.color ?? false;
      const count = integer("--count", options.count, 1, MAX_TASK_COUNT);
      const maxPages = integer("--max-pages", options.maxPages, 1, MAX_MAX_PAGES);
      const concurrency = integer("--concurrency", options.concurrency, 1, MAX_CONCURRENCY);
      const maxUsd = dollars("--max-usd", options.maxUsd ?? String(DEFAULT_GENERATE_MAX_USD));
      const model = options.model ?? DEFAULT_GENERATOR_MODEL;
      if (!/^https?:\/\//.test(url)) {
        throw new ShakedownError("INVALID_ARGUMENT", `expected an http(s) URL, not "${url}"`, {
          hint: "Pass the docs site's address, starting with https://, e.g. https://resend.com/docs",
        });
      }

      const loaded = await deps.loadConfigOrDefaults({
        ...(options.config === undefined ? {} : { configPath: options.config }),
        defaultModel: { provider: "openrouter", id: model },
      });
      const secrets = deps.resolveSecrets(
        loaded.config,
        process.env,
        deps.readEnvFile(dirname(loaded.path)),
      );
      const modelKeyName = MODEL_PROVIDERS.openrouter.keyEnv;
      const modelKey = secrets.find((s) => s.secret.name === modelKeyName);
      if (modelKey === undefined) {
        throw new ShakedownError("MISSING_SECRET", `not set: ${modelKeyName}`, {
          hint: "Generating tasks calls a model through OpenRouter. Add the key to .env or your shell.",
        });
      }
      // Proving tasks needs Docker. Find out before paying for any model calls.
      await deps.dockerVersion();

      const llm = new LlmGateway({
        apiKey: modelKey.secret,
        maxUsd,
        cacheDir: join(loaded.paths.outDir, "cache", "llm"),
      });
      const uninstall = deps.installSignalCleanup({
        onSignal: () => io.stderr("\nStopping: removing sandbox containers.\n"),
      });
      let generation: Generation;
      let dir: string;
      try {
        ({ generation, dir } = await deps.runGeneration({
          startUrl: url,
          loaded,
          llm,
          keys: secrets.filter((s) => s.secret.name !== modelKeyName),
          model,
          count,
          maxPages,
          concurrency,
          // Absolute, because generation.json records where each task went, and
          // `shakedown review` may be run from another folder.
          ...(options.tasksDir === undefined ? {} : { tasksDir: resolve(options.tasksDir) }),
          onEvent: (event) => printGenerationEvent(event, ctx, color),
        }));
      } finally {
        uninstall();
      }
      io.stdout(formatGenerationSummary(generation, join(dir, GENERATION_FILE), color));
      ctx.exitCode = generationExitCode(generation);
      printJson(ctx, "generate", { path: join(dir, GENERATION_FILE), generation });
    });
}

type Style = Parameters<typeof styleText>[0];

function painter(color: boolean) {
  return (style: Style, text: string) =>
    color ? styleText(style, text, { validateStream: false }) : text;
}

/** Progress on stderr: what was read, written, run and repaired. */
export function printGenerationEvent(
  event: GenerationEvent,
  ctx: CliContext,
  color: boolean,
): void {
  const paint = painter(color);
  const say = (text: string) => ctx.io.stderr(`${text}\n`);
  switch (event.type) {
    case "docs": {
      const { pageMap } = event;
      const extra = [
        pageMap.skipped.length > 0 ? `${pageMap.skipped.length} skipped` : "",
        pageMap.truncated ? "stopped at --max-pages" : "",
      ].filter(Boolean);
      say(
        `Read ${plural(pageMap.pages.length, "page")} from ${pageMap.startUrl} (found by ${pageMap.discovery})` +
          (extra.length ? paint("dim", ` · ${extra.join(" · ")}`) : ""),
      );
      const narrow = narrowRead(pageMap.startUrl, pageMap.pages.length);
      if (narrow !== undefined) {
        say(
          paint(
            "yellow",
            `  Only pages under ${narrow.scope} are read. To read more of the docs, start from ${narrow.widerUrl}`,
          ),
        );
      }
      return;
    }
    case "generate": {
      const e = event.event;
      if (e.type === "planned") say(`Writing ${plural(e.ideas.length, "task")}`);
      else if (e.type === "accepted") say(paint("dim", `  written: ${e.title}`));
      else say(`  ${paint("yellow", "dropped:")} ${e.title}: ${first(e.problems)}`);
      return;
    }
    case "proving":
      say(
        event.attempt === 1
          ? `Running ${event.taskIds.length} reference solutions in the sandbox`
          : `Running ${event.taskIds.length} repaired tasks again`,
      );
      return;
    case "run":
      if (event.event.type === "warning") {
        say(`${paint("yellow", "Warning:")} ${event.event.runId}: ${event.event.message}`);
      }
      return;
    case "proved":
      say(
        event.passed
          ? `  ${paint("green", "✓")} ${event.taskId}`
          : `  ${paint("red", "✗")} ${event.taskId}: ${first(event.problems.slice(1))}`,
      );
      return;
    case "repairing":
      say(paint("dim", `  sending ${event.taskId}'s failure back to the model`));
      return;
  }
}

export function formatGenerationSummary(
  generation: Generation,
  recordPath: string,
  color: boolean,
): string {
  const paint = painter(color);
  const cwd = process.cwd();
  const accepted = generation.tasks.filter((t) => t.status === "accepted");
  const lines = [
    "",
    `${accepted.length} of ${generation.requested} tasks written · $${generation.costUsd.toFixed(4)}`,
  ];
  for (const task of generation.tasks) {
    if (task.status === "accepted" && task.taskDir !== undefined) {
      lines.push(`  ${paint("green", "✓")} ${displayPath(task.taskDir, cwd)}`);
    } else {
      const name = task.taskId ?? task.title;
      const stage = task.stage === "generate" ? "broke a task rule" : "its solution didn't pass";
      lines.push(`  ${paint("red", "✗")} ${name} ${paint("dim", `(${stage})`)}`);
    }
  }
  lines.push(paint("dim", `Record: ${displayPath(recordPath, cwd)}`));
  if (accepted.length > 0) {
    lines.push("Read the tasks before trusting a score: shakedown review, then shakedown run");
  }
  return `${lines.join("\n")}\n`;
}

/** 0 when at least one task was written; 1 when none survived. */
export function generationExitCode(generation: Generation): ExitCode {
  return generation.tasks.some((t) => t.status === "accepted")
    ? ExitCode.Success
    : ExitCode.TasksFailed;
}

function first(problems: readonly string[]): string {
  const [line = "no reason given"] = problems;
  const text = line.replace(/^- /, "");
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

export function integer(flag: string, value: string | undefined, min: number, max: number): number {
  const n = Number(value);
  if (value === undefined || !Number.isInteger(n) || n < min || n > max) {
    throw new ShakedownError(
      "INVALID_ARGUMENT",
      `${flag} must be a whole number from ${min} to ${max}, not "${value}"`,
    );
  }
  return n;
}

export function dollars(flag: string, value: string): number {
  const n = Number(value);
  if (value.trim() === "" || !Number.isFinite(n) || n <= 0 || n > 100) {
    throw new ShakedownError(
      "INVALID_ARGUMENT",
      `${flag} must be a dollar amount above 0 and at most 100, not "${value}"`,
    );
  }
  return n;
}
