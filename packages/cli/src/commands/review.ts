import { join } from "node:path";
import { DEFAULT_AGENT_MODEL, REVIEW_FILE } from "@shakedownhq/core";
import type { Command } from "commander";
import type { CliContext } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { displayPath } from "./run.js";

// `shakedown review` (ADR 0035): read each generated task with its reference
// solution, and keep or delete it.

export function registerReview(program: Command, ctx: CliContext): void {
  program
    .command("review")
    .description("read each generated task with the solution that proved it, and keep or delete it")
    .argument("[generationId]", "which generation (default: the newest)")
    .option(
      "-c, --config <path>",
      "config file to use (default: the shakedown.config file here, if any)",
    )
    .option("--again", "go through tasks that were already reviewed too")
    .action(async (id: string | undefined, options: { config?: string; again?: boolean }) => {
      const { deps, io } = ctx;
      const loaded = await deps.loadConfigOrDefaults({
        ...(options.config === undefined ? {} : { configPath: options.config }),
        defaultModel: { provider: "openrouter", id: DEFAULT_AGENT_MODEL },
      });
      const dir = deps.findGeneration(loaded.paths.outDir, id);
      const cwd = process.cwd();
      io.stdout(
        [
          `Reviewing ${displayPath(dir, cwd)}`,
          "Each task's reference solution passed every check in the sandbox. Ask whether the task",
          "is one a developer would really ask, whether its checks test what the prompt asks (not",
          "more, not less), and whether it needs the docs. Edit the files in the task's folder if",
          "it only needs a fix. Decisions are saved after each task; q (or Ctrl+D) stops.",
          "",
        ].join("\n"),
      );
      const prompt = deps.openPrompt();
      try {
        const outcome = await deps.reviewTasks({
          dir,
          again: options.again === true,
          io: { ask: prompt.ask, print: io.stdout },
        });
        const lines = [
          "",
          `Kept ${outcome.kept}, deleted ${outcome.deleted}; ${outcome.remaining} still to review.`,
        ];
        if (outcome.missing.length > 0) {
          lines.push(`Already gone: ${outcome.missing.join(", ")}`);
        }
        lines.push(`Record: ${displayPath(join(dir, REVIEW_FILE), cwd)}`);
        io.stdout(`${lines.join("\n")}\n`);
      } finally {
        prompt.close();
      }
      ctx.exitCode = ExitCode.Success;
    });
}
