import { SCHEMA_VERSION, ShakedownError } from "@shakedown-dev/core";
import { CommanderError } from "commander";
import type { CliContext } from "./context.js";

// `--json` (ADR 0048): stdout gets exactly one JSON document, the records the
// command saved, and nothing else. Progress stays on stderr. A failure is a
// JSON document too, so a script always gets something it can parse.

export const JSON_OPTION = ["--json", "print the result as one JSON document on stdout"] as const;

/** True when `argv` (in `process.argv` form) asks for JSON. Read before parsing, so even a usage error comes out as JSON. */
export function wantsJson(argv: readonly string[]): boolean {
  const args = argv.slice(2);
  const end = args.indexOf("--");
  return (end === -1 ? args : args.slice(0, end)).includes("--json");
}

/**
 * Writes the command's result, when `--json` was given. Does nothing otherwise,
 * so commands call it unconditionally after their human output.
 */
export function printJson(ctx: CliContext, command: string, result: Record<string, unknown>): void {
  ctx.jsonOut?.(
    `${JSON.stringify(
      {
        schemaVersion: SCHEMA_VERSION,
        command,
        ok: true,
        durationMs: Date.now() - ctx.startedAt,
        ...result,
      },
      null,
      2,
    )}\n`,
  );
}

export interface JsonError {
  /** A ShakedownError code, `USAGE` for a bad command line, or `INTERNAL` for a bug. */
  code: string;
  category: "usage" | "config" | "environment" | "internal";
  message: string;
  hint?: string;
}

/** How an error reads in JSON. */
export function jsonError(error: unknown): JsonError {
  if (error instanceof ShakedownError) {
    return {
      code: error.code,
      category: error.category,
      message: error.message,
      ...(error.hint === undefined ? {} : { hint: error.hint }),
    };
  }
  if (error instanceof CommanderError) {
    return {
      code: "USAGE",
      category: "usage",
      message: error.message.replace(/^error: /, ""),
      hint: "run `shakedown --help` for usage",
    };
  }
  return {
    code: "INTERNAL",
    category: "internal",
    message: error instanceof Error ? error.message : String(error),
    hint: "This is a bug in Shakedown: https://github.com/suyashpradhan/shakedown/issues",
  };
}

/** Writes a failure as JSON, when `--json` was given. */
export function printJsonError(ctx: CliContext, error: unknown): void {
  ctx.jsonOut?.(
    `${JSON.stringify(
      {
        schemaVersion: SCHEMA_VERSION,
        ok: false,
        durationMs: Date.now() - ctx.startedAt,
        error: jsonError(error),
      },
      null,
      2,
    )}\n`,
  );
}
