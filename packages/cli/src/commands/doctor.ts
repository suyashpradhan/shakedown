import { styleText } from "node:util";
import type { DoctorCheck } from "@shakedownhq/core";
import type { Command } from "commander";
import type { CliContext } from "../context.js";
import { ExitCode, exitCodeFor } from "../exit-codes.js";
import { JSON_OPTION, printJson } from "../json.js";

export function registerDoctor(program: Command, ctx: CliContext): void {
  program
    .command("doctor")
    .description("check that this machine and project are ready: Node, Docker, config, keys")
    .option("-c, --config <path>", "config file to use (default: shakedown.config.ts here)")
    .option(...JSON_OPTION)
    .action(async (options: { config?: string }) => {
      const checks = await ctx.deps.runDoctor({ configPath: options.config });
      ctx.io.stdout(formatDoctorReport(checks, ctx.io.color ?? false));
      ctx.exitCode = doctorExitCode(checks);
      printJson(ctx, "doctor", { checks });
    });
}

const MARKS = {
  pass: { mark: "✓", style: "green" },
  warn: { mark: "!", style: "yellow" },
  fail: { mark: "✗", style: "red" },
  skip: { mark: "-", style: "dim" },
} as const;

/** One line per check, hints indented below failures, and a one-line verdict. */
export function formatDoctorReport(checks: readonly DoctorCheck[], color: boolean): string {
  const paint = (style: Parameters<typeof styleText>[0], text: string) =>
    color ? styleText(style, text, { validateStream: false }) : text;

  const lines: string[] = [];
  for (const check of checks) {
    const { mark, style } = MARKS[check.status];
    lines.push(`${paint(style, mark)} ${check.summary}`);
    if ((check.status === "fail" || check.status === "warn") && check.hint !== undefined) {
      lines.push(`    ${paint("dim", `hint: ${check.hint}`)}`);
    }
  }
  const failed = checks.filter((check) => check.status === "fail").length;
  const warned = checks.filter((check) => check.status === "warn").length;
  lines.push(
    "",
    failed === 0
      ? warned === 0
        ? "Ready: all checks passed."
        : `Ready, with ${warned === 1 ? "1 warning" : `${warned} warnings`} above: nothing to fix first.`
      : `${failed} ${failed === 1 ? "problem" : "problems"} found. Fix ${failed === 1 ? "it" : "them"} and run \`shakedown doctor\` again.`,
  );
  return `${lines.join("\n")}\n`;
}

/**
 * 0 when everything passed. Otherwise the most serious failure's code, so a
 * missing Docker (3) outranks a config typo (2).
 */
export function doctorExitCode(checks: readonly DoctorCheck[]): ExitCode {
  let code: ExitCode = ExitCode.Success;
  for (const check of checks) {
    if (check.status === "fail") {
      const failure = exitCodeFor(check.category ?? "internal");
      code = failure > code ? failure : code;
    }
  }
  return code;
}
