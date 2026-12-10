import { dirname } from "node:path";
import { styleText } from "node:util";
import {
  type ArmTally,
  DEFAULT_AGENT_MODEL,
  type ExperimentRecord,
  type Lift,
  MAX_CONCURRENCY,
  modelKeys,
  ShakedownError,
  VERIFY_REPEATS,
  type VerifyEvent,
} from "@shakedownhq/core";
import type { Command } from "commander";
import type { CliContext } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { JSON_OPTION, printJson } from "../json.js";
import { withLiveView } from "../live/with-live-view.js";
import { dollars, integer } from "./generate.js";
import { displayPath, printRunEvent } from "./run.js";

// `shakedown verify [fixId]` (ADR 0042): each proposed fix's tasks re-run in
// two alternating arms, the baseline and the fix, and the lift between their
// pass rates measured in code, with a 95% interval. Saved as the check's
// experiments.json.

export const DEFAULT_VERIFY_BUDGET_USD = 1;

interface VerifyOptions {
  config?: string;
  check?: string;
  repeats?: string;
  budget?: string;
  concurrency?: string;
}

export function registerVerify(program: Command, ctx: CliContext): void {
  program
    .command("verify")
    .description(
      "measure each proposed fix: re-run its tasks with and without it, and report the lift",
    )
    .argument("[fixId]", "which fix (default: every proposed fix)")
    .option("--check <checkId>", "which check (default: the newest)")
    .option(
      "-c, --config <path>",
      "config file to use (default: the shakedown.config file here, if any)",
    )
    .option("-r, --repeats <n>", "runs per task, model and arm, 1 to 20", String(VERIFY_REPEATS))
    .option(
      "--budget <usd>",
      "spend limit for every experiment together",
      String(DEFAULT_VERIFY_BUDGET_USD),
    )
    .option("-j, --concurrency <n>", `sandbox runs at the same time, 1 to ${MAX_CONCURRENCY}`, "2")
    .option(...JSON_OPTION)
    .action(async (fixId: string | undefined, options: VerifyOptions) => {
      const { deps, io } = ctx;
      const color = io.color ?? false;
      const repeats = integer("--repeats", options.repeats ?? String(VERIFY_REPEATS), 1, 20);
      const budgetUsd = dollars("--budget", options.budget ?? String(DEFAULT_VERIFY_BUDGET_USD));
      const concurrency = integer("--concurrency", options.concurrency ?? "2", 1, MAX_CONCURRENCY);
      const loaded = await deps.loadConfigOrDefaults({
        ...(options.config === undefined ? {} : { configPath: options.config }),
        defaultModel: { provider: "openrouter", id: DEFAULT_AGENT_MODEL },
      });
      const dir = deps.findCheck(loaded.paths.outDir, options.check);
      const check = deps.readCheck(dir);
      const analysis = deps.readAnalysis(dir);
      const fixes = deps.readFixes(dir);
      if (fixes === undefined) {
        throw new ShakedownError("INVALID_ARGUMENT", `${dir} has no fixes.json`, {
          hint: "Propose fixes first: shakedown fix",
        });
      }

      const secrets = deps.resolveSecrets(
        loaded.config,
        process.env,
        deps.readEnvFile(dirname(loaded.path)),
        dirname(loaded.path),
      );
      for (const keyName of modelKeys(loaded.config).keys()) {
        if (!secrets.some((s) => s.secret.name === keyName)) {
          throw new ShakedownError("MISSING_SECRET", `not set: ${keyName}`, {
            hint: "verify runs the agents again, with the config's models. Add the key to .env or your shell.",
          });
        }
      }
      await deps.dockerVersion();

      const models = check.models.map((m) => m.id).join(", ");
      io.stderr(
        `Verifying ${displayPath(dir, process.cwd())} · ${models} · ${repeats} ${repeats === 1 ? "run" : "runs"} per task and arm · up to $${budgetUsd.toFixed(2)}\n`,
      );
      const result = await withLiveView(ctx, async (live) => {
        const uninstall = deps.installSignalCleanup({
          onSignal: () =>
            live.io.stderr("\nStopping: removing sandbox containers. Finished runs are saved.\n"),
        });
        try {
          return await deps.verifyCheck({
            outDir: loaded.paths.outDir,
            checkDir: dir,
            check,
            analysis,
            fixes,
            loaded,
            secrets,
            budgetUsd,
            repeats,
            concurrency,
            ...(fixId === undefined ? {} : { fixIds: [fixId] }),
            onEvent: (event) => printVerifyEvent(event, live, live.io.color ?? false),
          });
        } finally {
          uninstall();
        }
      });
      io.stdout(formatExperiments(result.records, { path: result.path, color }));
      ctx.exitCode = ExitCode.Success;
      printJson(ctx, "verify", {
        path: result.path,
        experiments: result.records,
        costUsd: result.costUsd,
      });
    });
}

export function printVerifyEvent(event: VerifyEvent, ctx: CliContext, color: boolean): void {
  if (event.type === "verifying") {
    ctx.io.stderr(`  ${event.fixes} ${event.fixes === 1 ? "fix" : "fixes"} to verify\n`);
  } else if (event.type === "experiment") {
    ctx.io.stderr(
      `  ${event.fixId}: ${event.tasks} ${event.tasks === 1 ? "task" : "tasks"}, ${event.runs} runs, up to $${event.budgetUsd.toFixed(2)}\n`,
    );
  } else if (event.type === "run") {
    printRunEvent(event.event, ctx, color);
  } else {
    ctx.io.stderr(
      `  [${event.done}/${event.of}] ${event.record.fixId}: ${liftLine(event.record)}\n`,
    );
  }
}

/** `+40 pts [−5, +71]`: a lift and its interval, in percentage points. */
export function points(lift: Lift): string {
  const pt = (x: number) => {
    const n = Math.round(x * 100);
    return n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0";
  };
  return `${pt(lift.lift)} pts [${pt(lift.low)}, ${pt(lift.high)}]`;
}

const tally = (t: ArmTally) => `${t.passed}/${t.counted}`;

/** One line for a fix's experiment, as `check` and `analyze` show it under the fix. */
export function liftLine(record: ExperimentRecord): string {
  if (record.status === "not_verifiable") return `Not verifiable: ${record.reason}`;
  if (record.status === "skipped") return `Not verified: ${record.reason}`;
  if (record.lift === null) {
    return `Not measured: no run in ${record.baseline.counted === 0 ? "the baseline" : "the fix arm"} said anything about the docs`;
  }
  const verdict = {
    improved: "holds across repeats",
    worse: "made things worse, across repeats",
    inconclusive: "inconclusive: could be luck",
  }[record.outcome];
  const what =
    record.measure === "pass_without_workaround" ? "pass without working around the docs" : "pass";
  return `Lift ${points(record.lift)} · ${tally(record.baseline)} → ${tally(record.fix)} ${what} · ${verdict}`;
}

/** The experiments run, in fix order: each arm's pass rate, the lift, and what to make of it. */
export function formatExperiments(
  records: readonly ExperimentRecord[],
  options: { path: string; color: boolean },
): string {
  const { color } = options;
  const paint = (style: Parameters<typeof styleText>[0], text: string) =>
    color ? styleText(style, text, { validateStream: false }) : text;
  const measured = records.filter((r) => r.status === "measured");
  const cost = measured.reduce((sum, r) => sum + r.costUsd, 0);
  const lines = [
    "",
    `${records.length} ${records.length === 1 ? "fix" : "fixes"} · ${measured.length} measured · $${cost.toFixed(4)}`,
  ];
  if (records.length === 0) lines.push("No proposed fixes to verify.");
  records.forEach((r, i) => {
    const n = `  ${i + 1}. `;
    const pad = " ".repeat(n.length);
    if (r.status !== "measured") {
      lines.push(paint("dim", `${n}${r.fixId} · ${liftLine(r)}`));
      return;
    }
    const style = r.outcome === "improved" ? "green" : r.outcome === "worse" ? "red" : "yellow";
    lines.push(
      `${n}${paint("bold", r.fixId)} · ${paint(style, r.outcome)}`,
      `${pad}${liftLine(r)}`,
    );
    if (r.tasks.length > 1) {
      for (const t of r.tasks) {
        lines.push(paint("dim", `${pad}${t.taskId}: ${tally(t.baseline)} → ${tally(t.fix)}`));
      }
    }
    const errors = r.baseline.errors + r.fix.errors;
    if (errors > 0) {
      lines.push(
        paint("magenta", `${pad}${errors} runs hit an infrastructure error and aren't counted`),
      );
    }
    const met =
      r.kind === "agents_file"
        ? `The fix arm's model was given the AGENTS.md in ${r.fix.reached} of ${r.fix.counted} runs.`
        : `Fetched the page: ${r.baseline.reached} of ${r.baseline.counted} baseline runs, ${r.fix.reached} of ${r.fix.counted} fix runs.`;
    lines.push(
      paint(r.fix.reached < r.fix.counted ? "yellow" : "dim", `${pad}${met}`),
      paint(
        "dim",
        `${pad}Measured on the finding's own tasks, which the fixer saw: other tasks may gain less.`,
      ),
    );
    if (r.stopReason !== undefined)
      lines.push(paint("yellow", `${pad}Stopped early: ${r.stopReason}`));
  });
  lines.push(paint("dim", `Record: ${displayPath(options.path, process.cwd())}`));
  return `${lines.join("\n")}\n`;
}
