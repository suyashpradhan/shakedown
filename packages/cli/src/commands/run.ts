import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { styleText } from "node:util";
import {
  createJudge,
  DEFAULT_JUDGE_MODEL,
  type FinishedRun,
  type HelperModel,
  helperGateway,
  helperModelId,
  MAX_CONCURRENCY,
  type ResolvedSecret,
  type RunAllResult,
  type RunEvent,
  resolveHelper,
  type ShakedownConfig,
  ShakedownError,
  type VerdictStatus,
} from "@shakedownhq/core";
import type { Command } from "commander";
import type { CliContext } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { painter, VERDICT_MARKS } from "../format.js";
import { JSON_OPTION, printJson } from "../json.js";
import { withLiveView } from "../live/with-live-view.js";

interface RunOptions {
  config?: string;
  task?: string;
  repeats?: string;
  concurrency?: string;
  minPassRate?: string;
  judge?: boolean;
}

export function registerRun(program: Command, ctx: CliContext): void {
  program
    .command("run")
    .description("run the tasks against every configured agent and model, and save the results")
    .option("-c, --config <path>", "config file to use (default: the shakedown.config file here)")
    .option("-t, --task <path>", "run only this task folder")
    .option("-r, --repeats <n>", "repeats per task, agent and model (default: from the config)")
    .option("-j, --concurrency <n>", `runs at the same time, 1 to ${MAX_CONCURRENCY}`, "2")
    .option("--min-pass-rate <rate>", "exit 1 if fewer runs than this pass, 0 to 1", "1")
    .option("--no-judge", "don't judge passing runs, even if the config turns the judge on")
    .option(...JSON_OPTION)
    .action(async (options: RunOptions) => {
      const { deps, io } = ctx;
      const color = io.color ?? false;
      const repeats =
        options.repeats === undefined ? undefined : integer("--repeats", options.repeats, 1, 20);
      const concurrency = integer("--concurrency", options.concurrency ?? "2", 1, MAX_CONCURRENCY);
      const minPassRate = rate("--min-pass-rate", options.minPassRate ?? "1");

      const loaded = await deps.loadConfig(
        options.config === undefined ? {} : { configPath: options.config },
      );
      if (repeats !== undefined) loaded.config = { ...loaded.config, repeats };
      const tasks =
        options.task === undefined
          ? deps.loadTasks(loaded.paths.tasksDir)
          : [deps.loadTask(resolve(options.task))];
      const secrets = deps.resolveSecrets(
        loaded.config,
        process.env,
        deps.readEnvFile(dirname(loaded.path)),
        dirname(loaded.path),
      );

      const judge =
        options.judge === false || loaded.config.judge === undefined
          ? undefined
          : makeJudge(loaded.config, loaded.config.judge, secrets, loaded.paths.outDir);

      const result: RunAllResult = await withLiveView(ctx, async (live) => {
        const uninstall = deps.installSignalCleanup({
          onSignal: () =>
            live.io.stderr(
              "\nStopping: removing this run's containers. Finished runs are saved.\n",
            ),
        });
        try {
          return await deps.runAll({
            loaded,
            tasks,
            secrets,
            concurrency,
            ...(judge === undefined ? {} : { judge }),
            onEvent: (event) => printRunEvent(event, live, live.io.color ?? false),
          });
        } finally {
          uninstall();
        }
      });
      io.stdout(formatSummary(result, displayPath(loaded.paths.outDir, process.cwd()), color));
      ctx.exitCode = runExitCode(result, minPassRate);
      printJson(ctx, "run", {
        runs: result.runs.map((r) => ({
          runId: r.runId,
          path: join(loaded.paths.outDir, "runs", r.runId),
          taskId: r.run.task.manifest.id,
          agent: r.run.agent,
          model: r.run.model,
          repeatIndex: r.run.repeatIndex,
          exitReason: r.exitReason,
          verdict: r.verdict,
          costUsd: r.costUsd,
          judgeCostUsd: r.judgeCostUsd,
          durationMs: r.durationMs,
        })),
        skipped: result.skipped,
        ...(result.stopReason === undefined ? {} : { stopReason: result.stopReason }),
        costUsd: { agents: result.totalCostUsd, judge: result.totalJudgeCostUsd },
      });
    });
}

/** The judge, on the helper model (ADR 0070), with its own spend limit. */
export function makeJudge(
  config: ShakedownConfig,
  judge: { model?: string | undefined; maxUsd: number },
  secrets: readonly ResolvedSecret[],
  outDir: string,
) {
  let helper: HelperModel;
  try {
    helper = resolveHelper(config, secrets);
  } catch (error) {
    if (error instanceof ShakedownError && error.code === "MISSING_SECRET") {
      throw new ShakedownError("MISSING_SECRET", error.message, {
        hint: "The judge calls the helper model. Add its key to .env or your shell, or pass --no-judge.",
      });
    }
    throw error;
  }
  const llm = helperGateway(helper, {
    maxUsd: judge.maxUsd,
    cacheDir: join(outDir, "cache", "llm"),
  });
  return createJudge({ llm, model: helperModelId(helper, judge.model, DEFAULT_JUDGE_MODEL) });
}

function label(run: FinishedRun["run"]): string {
  return `${run.task.manifest.id} · ${run.model.provider}/${run.model.id} · repeat ${run.repeatIndex + 1}`;
}

/**
 * Progress on stderr; each finished run on stdout, with its first reason when
 * it didn't pass. With the live view on, the board shows progress and passes,
 * so only runs that didn't pass get a line (with their reason), unless stdout
 * is a pipe, which still gets every run.
 */
export function printRunEvent(event: RunEvent, ctx: CliContext, color: boolean): void {
  const paint = painter(color);
  if (ctx.live !== undefined) {
    ctx.live.update(event);
    if (event.type === "planned" || event.type === "progress") return;
    if (event.type === "started" || event.type === "judging") return;
    if (event.type === "finished" && event.verdict.status === "pass" && ctx.live.stdoutIsTerminal) {
      return;
    }
  }
  if (event.type === "planned" || event.type === "progress") {
    return;
  } else if (event.type === "started") {
    ctx.io.stderr(paint("dim", `▶ [${event.position}/${event.total}] ${label(event.run)}\n`));
  } else if (event.type === "judging") {
    ctx.io.stderr(paint("dim", `  judging ${event.runId}\n`));
  } else if (event.type === "finished") {
    ctx.io.stdout(formatRunLine(event, event.position, event.total, color));
  } else if (event.type === "warning") {
    ctx.io.stderr(`${paint("yellow", "Warning:")} ${event.runId}: ${event.message}\n`);
  } else {
    ctx.io.stderr(`${paint("yellow", "Not starting more runs:")} ${event.reason}\n`);
  }
}

export function formatRunLine(
  run: FinishedRun,
  position: number,
  total: number,
  color: boolean,
): string {
  const paint = painter(color);
  const { mark, style } = VERDICT_MARKS[run.verdict.status];
  const facts = `${(run.durationMs / 1000).toFixed(1)}s · $${run.costUsd.toFixed(4)} · ${run.runId}`;
  const lines = [
    `${paint(style, `${mark} ${run.verdict.status}`)} [${position}/${total}] ${label(run.run)} ${paint("dim", `(${facts})`)}`,
  ];
  const [reason] = run.verdict.reasons;
  if (run.verdict.status !== "pass" && reason !== undefined) {
    lines.push(`    ${paint("dim", reason.length > 300 ? `${reason.slice(0, 300)}…` : reason)}`);
  }
  return `${lines.join("\n")}\n`;
}

export function formatSummary(result: RunAllResult, outDir: string, color: boolean): string {
  const paint = (style: Parameters<typeof styleText>[0], text: string) =>
    color ? styleText(style, text, { validateStream: false }) : text;
  const count = (status: VerdictStatus) =>
    result.runs.filter((r) => r.verdict.status === status).length;
  const parts = (["pass", "fail", "incomplete", "error"] as const)
    .map((status) => [status, count(status)] as const)
    .filter(([, n]) => n > 0)
    .map(([status, n]) => `${n} ${status}`);
  const judged = result.runs.length - count("error");
  const passRate = judged === 0 ? "n/a" : `${Math.round((count("pass") / judged) * 100)}%`;
  const lines = [
    "",
    `${result.runs.length} ${result.runs.length === 1 ? "run" : "runs"}: ${parts.join(", ") || "none"} · pass rate ${passRate} · $${result.totalCostUsd.toFixed(4)}` +
      (result.runs.some((r) => r.verdict.judge !== undefined)
        ? ` · judge $${result.totalJudgeCostUsd.toFixed(4)}`
        : ""),
  ];
  if (result.skipped > 0) {
    lines.push(paint("yellow", `${result.skipped} not started: ${result.stopReason ?? "stopped"}`));
  }
  lines.push(paint("dim", `Results: ${outDir}/runs/`));
  return `${lines.join("\n")}\n`;
}

/**
 * - 3 when nothing could be judged (every run hit an infrastructure error),
 *   or the provider refused the key: fix the environment, then rerun.
 * - 1 when the pass rate, over runs that could be judged, is below the minimum.
 * - 0 otherwise.
 */
export function runExitCode(result: RunAllResult, minPassRate: number): ExitCode {
  const judged = result.runs.filter((r) => r.verdict.status !== "error");
  const refused = result.stopReason?.startsWith("the model provider refused") ?? false;
  if (judged.length === 0 || refused) return ExitCode.EnvironmentError;
  const passed = judged.filter((r) => r.verdict.status === "pass").length;
  return passed / judged.length < minPassRate ? ExitCode.TasksFailed : ExitCode.Success;
}

/**
 * `path` relative to `cwd` when it's inside it (`.shakedown`), absolute when
 * it isn't: `../../../../tmp/demo/.shakedown` helps nobody.
 */
export function displayPath(path: string, cwd: string): string {
  const rel = relative(cwd, path);
  if (rel === "") return ".";
  return rel.startsWith("..") || isAbsolute(rel) ? path : rel;
}

function integer(flag: string, value: string, min: number, max: number): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ShakedownError(
      "INVALID_ARGUMENT",
      `${flag} must be a whole number from ${min} to ${max}, not "${value}"`,
    );
  }
  return n;
}

export function rate(flag: string, value: string): number {
  const n = Number(value);
  if (value.trim() === "" || !Number.isFinite(n) || n < 0 || n > 1) {
    throw new ShakedownError(
      "INVALID_ARGUMENT",
      `${flag} must be a number from 0 to 1, not "${value}"`,
    );
  }
  return n;
}
