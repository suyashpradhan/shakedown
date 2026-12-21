import { SHAKEDOWN_VERSION, ShakedownError } from "@shakedownhq/core";
import { Command, CommanderError } from "commander";
import { registerAnalyze } from "./commands/analyze.js";
import { registerCalibrate, registerLabel } from "./commands/calibration.js";
import { registerCheck } from "./commands/check.js";
import { registerDoctor } from "./commands/doctor.js";
import { registerFix } from "./commands/fix.js";
import { registerGenerate } from "./commands/generate.js";
import { registerInit } from "./commands/init.js";
import { registerReview } from "./commands/review.js";
import { registerRun } from "./commands/run.js";
import { registerShare } from "./commands/share.js";
import { registerUnshare } from "./commands/unshare.js";
import { registerVerify } from "./commands/verify.js";
import { registerDemo, registerView } from "./commands/view.js";
import {
  type CliContext,
  type CliDeps,
  type CliIo,
  createContext,
  defaultDeps,
  processIo,
} from "./context.js";
import { ExitCode, exitCodeFor } from "./exit-codes.js";
import { printJsonError, wantsJson } from "./json.js";

export type { CliIo } from "./context.js";

/**
 * Builds the `shakedown` command tree. Commands are registered here only once
 * they actually work, so `--help` never advertises something that doesn't exist.
 */
export function createProgram(ctx: CliContext): Command {
  const { io } = ctx;
  const program = new Command("shakedown")
    .description("Send real coding agents through your docs and APIs before your users' agents do.")
    .version(SHAKEDOWN_VERSION, "-v, --version", "print the Shakedown version")
    .helpOption("-h, --help", "show help")
    .showHelpAfterError("(run `shakedown --help` for usage)")
    // Help and the version go to the real stdout, even with --json: they were asked for.
    .configureOutput({ writeOut: ctx.jsonOut ?? io.stdout, writeErr: io.stderr })
    .exitOverride()
    .addHelpText("after", "\nDocs: https://github.com/suyashpradhan/shakedown");

  // The root command runs only when no subcommand matched. With no arguments,
  // show help instead of silently doing nothing. With leftover words, the user
  // most likely mistyped a command, so say that (Commander's default here is
  // "too many arguments", which is accurate but unhelpful).
  program.allowExcessArguments(true).action(() => {
    const [unknown] = program.args;
    if (unknown === undefined) {
      program.help();
    }
    program.error(`error: unknown command '${unknown}'`, {
      code: "commander.unknownCommand",
      exitCode: ExitCode.UsageOrConfigError,
    });
  });

  registerDemo(program, ctx);
  registerInit(program, ctx);
  registerDoctor(program, ctx);
  registerRun(program, ctx);
  registerGenerate(program, ctx);
  registerCheck(program, ctx);
  registerAnalyze(program, ctx);
  registerFix(program, ctx);
  registerVerify(program, ctx);
  registerReview(program, ctx);
  registerLabel(program, ctx);
  registerCalibrate(program, ctx);
  registerView(program, ctx);
  registerShare(program, ctx);
  registerUnshare(program, ctx);

  return program;
}

const ISSUES_URL = "https://github.com/suyashpradhan/shakedown/issues";

/** The message printed when an error escapes every handler: a bug, not a user mistake. */
export function formatInternalError(error: unknown): string {
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
  return [
    "shakedown: internal error. This is a bug in Shakedown, not in your setup.",
    `Please report it with the details below: ${ISSUES_URL}`,
    "",
    detail,
    "",
  ].join("\n");
}

/**
 * The message for an expected failure: what went wrong, what to do, and the
 * stable code to search for in docs/cli.md.
 */
export function formatError(error: ShakedownError): string {
  const lines = [`error [${error.code}]: ${error.message}`];
  if (error.hint !== undefined) {
    lines.push(`hint: ${error.hint}`);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Prints an error the CLI knows how to explain and returns its exit code.
 * Anything else is rethrown: `bin.ts` reports it as an internal error.
 */
export function handleError(error: unknown, io: CliIo): ExitCode {
  if (error instanceof CommanderError) {
    // Commander has already printed help, the version, or the error message.
    // Help and version report exitCode 0; everything else is a usage error.
    return error.exitCode === 0 ? ExitCode.Success : ExitCode.UsageOrConfigError;
  }
  if (error instanceof ShakedownError) {
    io.stderr(error.category === "internal" ? formatInternalError(error) : formatError(error));
    return exitCodeFor(error.category);
  }
  throw error;
}

/**
 * Parses `argv` (in `process.argv` form), runs the matching command and returns
 * the exit code. It never calls `process.exit()`, so output is always flushed
 * and tests can call it directly.
 */
export async function run(
  argv: readonly string[],
  io: CliIo = processIo,
  deps: CliDeps = defaultDeps,
): Promise<ExitCode> {
  const ctx = createContext(io, deps, { json: wantsJson(argv) });
  const program = createProgram(ctx);
  try {
    await program.parseAsync([...argv]);
    return ctx.exitCode;
  } catch (error) {
    // Help and --version end in a CommanderError with exit code 0: not a failure.
    const helped = error instanceof CommanderError && error.exitCode === 0;
    if (!helped) printJsonError(ctx, error);
    return handleError(error, io);
  }
}
