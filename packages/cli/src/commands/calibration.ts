import { dirname, resolve } from "node:path";
import { styleText } from "node:util";
import {
  type Agreement,
  CALIBRATION_FILES,
  type CalibrationReport,
  DEFAULT_CALIBRATION_DIR,
  DEFAULT_JUDGE_MODEL,
  helperModelId,
  resolveHelper,
} from "@shakedownhq/core";
import type { Command } from "commander";
import type { CliContext } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { JSON_OPTION, printJson } from "../json.js";
import { dollars } from "./generate.js";
import { displayPath, makeJudge } from "./run.js";

// `shakedown label` and `shakedown calibrate` (ADR 0033): a person labels the
// calibration set's runs, then the judge is measured against those labels.

const SET_OPTION = [
  "--set <dir>",
  "the calibration set's folder",
  DEFAULT_CALIBRATION_DIR,
] as const;

export function registerLabel(program: Command, ctx: CliContext): void {
  program
    .command("label")
    .description("label the calibration set's runs by hand, as the judge would")
    .option(...SET_OPTION)
    .option("--relabel", "go through runs that already have labels too")
    .action(async (options: { set: string; relabel?: boolean }) => {
      const { deps, io } = ctx;
      const dir = resolve(options.set);
      io.stdout(
        [
          "For each run you see what the judge sees: the task, the checks, the agent's steps,",
          "its requests and its diff. The folder holds the full files if you need more.",
          "Answer each criterion as a careful reviewer would. Your answers are saved after",
          "each run; q (or Ctrl+D) stops, and the next `shakedown label` carries on.",
          "",
        ].join("\n"),
      );
      const prompt = deps.openPrompt();
      try {
        const outcome = await deps.labelRuns({
          dir,
          relabel: options.relabel === true,
          io: { ask: prompt.ask, print: io.stdout },
        });
        io.stdout(
          `\nLabelled ${outcome.labelled} ${outcome.labelled === 1 ? "run" : "runs"}; ` +
            `${outcome.remaining} still unlabelled. Labels: ${displayPath(dir, process.cwd())}/${CALIBRATION_FILES.labels}\n`,
        );
      } finally {
        prompt.close();
      }
      ctx.exitCode = ExitCode.Success;
    });
}

export function registerCalibrate(program: Command, ctx: CliContext): void {
  program
    .command("calibrate")
    .description("judge the labelled calibration runs and report how far the judge agrees")
    .option(...SET_OPTION)
    .option(
      "-c, --config <path>",
      "config file to use (default: the shakedown.config file here, if any)",
    )
    .option(
      "-m, --model <id>",
      "judge model id (default: the config's judge.model, the helper model's, or the default)",
    )
    .option("--max-usd <usd>", "stop calling the judge once it has cost this much (default: 2)")
    .option(...JSON_OPTION)
    .action(async (options: { set: string; config?: string; model?: string; maxUsd?: string }) => {
      const { deps, io } = ctx;
      const dir = resolve(options.set);
      const loaded = await deps.loadConfigOrDefaults({
        ...(options.config === undefined ? {} : { configPath: options.config }),
        defaultModel: { provider: "openrouter", id: DEFAULT_JUDGE_MODEL },
      });
      const maxUsd =
        options.maxUsd === undefined
          ? (loaded.config.judge?.maxUsd ?? 2)
          : dollars("--max-usd", options.maxUsd);
      const secrets = deps.resolveSecrets(
        loaded.config,
        process.env,
        deps.readEnvFile(dirname(loaded.path)),
        dirname(loaded.path),
      );
      const model = helperModelId(
        resolveHelper(loaded.config, secrets),
        options.model ?? loaded.config.judge?.model,
        DEFAULT_JUDGE_MODEL,
      );
      const judge = makeJudge(loaded.config, { model, maxUsd }, secrets, loaded.paths.outDir);
      const report = await deps.calibrate({
        dir,
        judge,
        model,
        onEvent: (e) => io.stderr(`  judging ${e.runId} [${e.position}/${e.total}]\n`),
      });
      io.stdout(formatCalibration(report, displayPath(dir, process.cwd()), io.color ?? false));
      ctx.exitCode = ExitCode.Success;
      printJson(ctx, "calibrate", { report });
    });
}

const percent = (x: number | null) => (x === null ? "n/a" : `${Math.round(x * 100)}%`);
const kappa = (x: number | null) => (x === null ? "n/a" : x.toFixed(2));
const said = (answer: string) => answer.replace("_", " ");

function agreementLine(a: Agreement): string {
  return (
    `agreement ${percent(a.agreement)} · kappa ${kappa(a.kappa)} · ` +
    `${a.falseFails} false ${a.falseFails === 1 ? "fail" : "fails"} · ` +
    `${a.misses} ${a.misses === 1 ? "miss" : "misses"} (n=${a.n})`
  );
}

export function formatCalibration(report: CalibrationReport, dir: string, color: boolean): string {
  const paint = (style: Parameters<typeof styleText>[0], text: string) =>
    color ? styleText(style, text, { validateStream: false }) : text;
  const lines = [
    "",
    `Judge ${report.model} · ${report.runs} ${report.runs === 1 ? "run" : "runs"} · $${report.costUsd.toFixed(4)}`,
    `  Does the run fail?  ${agreementLine(report.runLevel)}`,
    `  Each criterion:     ${agreementLine(report.criterionLevel)}`,
    `  Judge unsure: ${report.unsure}`,
  ];
  if (report.disagreements.length > 0) {
    lines.push("", "Disagreements:");
    for (const d of report.disagreements) {
      const line = `  ${d.runId} ${d.criterionId}: you said ${said(d.human)}, the judge said ${said(d.judge)}.`;
      lines.push(
        d.judge === "not_met" ? paint("red", line) : line,
        paint("dim", `    ${d.rationale}`),
      );
    }
  }
  if (report.labelMismatches.length > 0) {
    lines.push(
      "",
      paint("yellow", "Labels that contradict how a run was built (check these first):"),
    );
    for (const m of report.labelMismatches) {
      lines.push(
        `  ${m.runId} ${m.criterionId}: built as ${said(m.expected)}, labelled ${said(m.human)}.`,
      );
    }
  }
  if (report.notJudged.length > 0) {
    lines.push("", paint("yellow", `Not judged: ${report.notJudged.join(", ")}`));
  }
  lines.push(paint("dim", `Report: ${dir}/${CALIBRATION_FILES.report}`));
  return `${lines.join("\n")}\n`;
}
