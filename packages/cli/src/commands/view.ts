import { relative } from "node:path";
import { DEFAULT_AGENT_MODEL, listReports, ShakedownError } from "@shakedown-dev/core";
import type { Command } from "commander";
import type { CliContext } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { painter } from "../format.js";

interface ViewOptions {
  config?: string;
  port?: string;
  open?: boolean;
}

export function registerView(program: Command, ctx: CliContext): void {
  program
    .command("view")
    .description("open the dashboard: every check, its runs, findings, fixes and experiments")
    .option("-c, --config <path>", "config file to use (default: shakedown.config.ts here, if any)")
    .option("-p, --port <n>", "port to listen on, 1 to 65535 (default: a free one)")
    .option("--no-open", "don't open a browser; just print the address")
    .action(async (options: ViewOptions) => {
      const { deps, io } = ctx;
      const paint = painter(io.color ?? false);
      const port = options.port === undefined ? 0 : portNumber(options.port);
      const loaded = await deps.loadConfigOrDefaults({
        ...(options.config === undefined ? {} : { configPath: options.config }),
        defaultModel: { provider: "openrouter", id: DEFAULT_AGENT_MODEL },
      });
      const outDir = loaded.paths.outDir;
      const checks = listReports(outDir).length;

      const server = await deps.startViewServer({ outDir, port });
      try {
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
        if (options.open !== false && !(await deps.openBrowser(server.url))) {
          io.stderr("Couldn't open a browser here: open the address above yourself.\n");
        }
        await deps.waitForStop();
      } finally {
        await server.close();
      }
      ctx.exitCode = ExitCode.Success;
    });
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
