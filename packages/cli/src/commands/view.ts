import { relative, resolve } from "node:path";
import {
  DEFAULT_AGENT_MODEL,
  listReports,
  readShareBundle,
  ShakedownError,
} from "@shakedownhq/core";
import type { Command } from "commander";
import type { CliContext } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { painter } from "../format.js";
import { JSON_OPTION, printJson } from "../json.js";
import type { ViewServer } from "../view/server.js";

interface ViewOptions {
  config?: string;
  port?: string;
  open?: boolean;
  share?: string;
}

// The recorded demo never loads a project, .env, saved runs or a live provider.
export function registerDemo(program: Command, ctx: CliContext): void {
  program
    .command("demo")
    .description("explore a recorded docs fix locally without Docker or API keys")
    .option("-p, --port <n>", "port to listen on, 1 to 65535 (default: a free one)")
    .option("--no-open", "print the local address without opening a browser")
    .option(...JSON_OPTION)
    .action(async (options: Pick<ViewOptions, "port" | "open">) => {
      const port = options.port === undefined ? 0 : portNumber(options.port);
      if (ctx.jsonOut) {
        printJson(ctx, "demo", {
          recorded: true,
          source:
            "https://github.com/suyashpradhan/shakedown-demo-docs/pull/5#issuecomment-7560149695",
          check: { passed: 4, workedAround: 4, runs: 4 },
          experiment: {
            measure: "pass_without_workaround",
            baseline: { passed: 1, runs: 7 },
            fix: { passed: 6, runs: 7 },
          },
        });
        return;
      }
      const server = await ctx.deps.startViewServer({ demo: true, port });
      await serveUntilStopped(ctx, server, options, () => {
        ctx.io.stdout(`Recorded demo: ${server.url}\n`);
        ctx.io.stderr(
          "All four runs passed with the wrong docs. Try the patch in your browser. No model calls or charges. Ctrl+C to stop.\n",
        );
      });
    });
}

export function registerView(program: Command, ctx: CliContext): void {
  program
    .command("view")
    .description("open the dashboard: every check, its runs, findings, fixes and experiments")
    .option(
      "-c, --config <path>",
      "config file to use (default: the shakedown.config file here, if any)",
    )
    .option("-p, --port <n>", "port to listen on, 1 to 65535 (default: a free one)")
    .option("--no-open", "don't open a browser; just print the address")
    .option(
      "--share <file>",
      "show one share bundle as its share page would, e.g. one written by shakedown share --dry-run",
    )
    .action(async (options: ViewOptions) => {
      const { deps, io } = ctx;
      const paint = painter(io.color ?? false);
      const port = options.port === undefined ? 0 : portNumber(options.port);

      if (options.share !== undefined) {
        if (options.config !== undefined) {
          throw new ShakedownError(
            "INVALID_ARGUMENT",
            "--share and --config can't be used together",
            {
              hint: "--share shows one file and reads no config: leave out --config.",
            },
          );
        }
        const path = resolve(options.share);
        const bundle = readShareBundle(path);
        const server = await deps.startViewServer({ share: JSON.stringify(bundle), port });
        await serveUntilStopped(ctx, server, options, () => {
          io.stdout(`Shared report preview: ${paint("bold", server.url)}\n`);
          io.stderr(
            paint(
              "dim",
              `Showing ${relative(process.cwd(), path)} as its share page would · nothing is uploaded · Ctrl+C to stop\n`,
            ),
          );
        });
        return;
      }

      const loaded = await deps.loadConfigOrDefaults({
        ...(options.config === undefined ? {} : { configPath: options.config }),
        defaultModel: { provider: "openrouter", id: DEFAULT_AGENT_MODEL },
      });
      const outDir = loaded.paths.outDir;
      const checks = listReports(outDir).length;

      const server = await deps.startViewServer({ outDir, port });
      await serveUntilStopped(ctx, server, options, () => {
        io.stdout(`Dashboard: ${paint("bold", server.url)}\n`);
        const where = relative(process.cwd(), outDir) || ".";
        io.stderr(
          paint(
            "dim",
            `Reading ${where} · ${checks} ${checks === 1 ? "check" : "checks"} · Ctrl+C to stop\n`,
          ),
        );
        if (checks === 0) {
          io.stderr(
            `${paint("yellow", "No checks yet.")} Run one in another terminal: shakedown check <url>\n`,
          );
        }
      });
    });
}

/** Says where it is, opens the browser unless told not to, and serves until Ctrl+C. */
async function serveUntilStopped(
  ctx: CliContext,
  server: ViewServer,
  options: ViewOptions,
  announce: () => void,
): Promise<void> {
  const { deps, io } = ctx;
  try {
    announce();
    if (options.open !== false && !(await deps.openBrowser(server.url))) {
      io.stderr("Couldn't open a browser here: open the address above yourself.\n");
    }
    await deps.waitForStop();
  } finally {
    await server.close();
  }
  ctx.exitCode = ExitCode.Success;
}

function portNumber(value: string): number {
  const n = Number(value);
  if (!/^\d+$/.test(value) || n < 1 || n > 65535) {
    throw new ShakedownError(
      "INVALID_ARGUMENT",
      `--port must be a whole number from 1 to 65535, not "${value}"`,
    );
  }
  return n;
}
