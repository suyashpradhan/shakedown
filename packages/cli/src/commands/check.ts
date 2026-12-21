import { dirname, join, resolve } from "node:path";
import { styleText } from "node:util";
import {
  CHECK_FILE,
  type CheckAnalysis,
  type CheckSession,
  type CheckSessionEvent,
  DEFAULT_AGENT_MODEL,
  DEFAULT_CHECK_BUDGET_USD,
  DEFAULT_CHECK_REPEATS,
  DEFAULT_CLASSIFIER_MODEL,
  DEFAULT_FIXER_MODEL,
  DEFAULT_GENERATOR_MODEL,
  DEFAULT_MAX_PAGES,
  DEFAULT_TASK_COUNT,
  type ExperimentRecord,
  type FixRecord,
  HttpUrlSchema,
  MAX_CONCURRENCY,
  MAX_MAX_PAGES,
  MAX_TASK_COUNT,
  modelsFromIds,
  narrowRead,
  resolveHelper,
  ShakedownError,
} from "@shakedownhq/core";
import type { Command } from "commander";
import type { CliContext } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { duration, plural } from "../format.js";
import { JSON_OPTION, printJson } from "../json.js";
import { withLiveView } from "../live/with-live-view.js";
import { formatAnalysis, printAnalysisEvent, scoreLines } from "./analyze.js";
import { printCheckPlan } from "./check-plan.js";
import { printFixEvent } from "./fix.js";
import { dollars, integer, printGenerationEvent } from "./generate.js";
import { displayPath, printRunEvent, rate } from "./run.js";
import { printVerifyEvent } from "./verify.js";

// `shakedown check <url>` (ADR 0034): docs URL in, verdicts out. Writes tasks
// from the docs into the check's own folder, runs agents on them, sums up pass
// rates and docs pages read, analyses the failures into findings (ADR 0040),
// proposes fixes for the top ones (ADR 0041) and measures each fix's lift by
// re-running its tasks with and without it (ADR 0042).

interface CheckOptions {
  dryRun?: boolean;
  smoke?: boolean;
  config?: string;
  tasks?: string;
  repeats?: string;
  models?: string;
  budget?: string;
  judge?: boolean;
  analyze?: boolean;
  fix?: boolean;
  verify?: boolean;
  generatorModel?: string;
  classifierModel?: string;
  fixerModel?: string;
  maxPages?: string;
  concurrency?: string;
  minPassRate?: string;
  tasksDir?: string | true;
}

const MAX_MODELS = 5;

export function registerCheck(program: Command, ctx: CliContext): void {
  program
    .command("check")
    .description(
      "write tasks from a docs site, run agents on them, report how they did and why they failed, and propose fixes with their measured lift",
    )
    .argument("<url>", "the docs site's root, e.g. https://resend.com/docs")
    .option(
      "--dry-run",
      "preview the plan and required keys without Docker, network calls or spending",
    )
    .option(
      "--smoke",
      "try one task once with one agent and model ($1 default, no judge, analysis, fixes or reruns)",
    )
    .option(
      "-c, --config <path>",
      "config file to use (default: the shakedown.config file here, if any)",
    )
    .option(
      "-n, --tasks <n>",
      `tasks to aim for, 1 to ${MAX_TASK_COUNT} (default: ${DEFAULT_TASK_COUNT}, smoke: 1)`,
    )
    .option(
      "--tasks-dir [path]",
      "run the tasks in this folder against <url> instead of writing new ones: committed tasks, run like tests (default with no path: the config's tasksDir)",
    )
    .option(
      "-r, --repeats <n>",
      `runs per task and model (default: the config's repeats, or ${DEFAULT_CHECK_REPEATS})`,
    )
    .option(
      "--models <ids>",
      `the agents' model ids, comma-separated: ids the config lists, or OpenRouter ids (default: the config's, or ${DEFAULT_AGENT_MODEL})`,
    )
    .option(
      "--budget <usd>",
      `spend threshold for the whole check (default: $${DEFAULT_CHECK_BUDGET_USD}, smoke: $1)`,
    )
    .option("--judge", "judge passing runs (default: on if the config has a judge section)")
    .option("--no-judge", "don't judge, even if the config turns the judge on")
    .option("--no-analyze", "don't classify failures into findings at the end")
    .option("--no-fix", "don't propose fixes for the top findings")
    .option("--no-verify", "don't measure the fixes by re-running their tasks")
    .option(
      "--generator-model <id>",
      `model id that writes the tasks (default: the helper model's, or ${DEFAULT_GENERATOR_MODEL})`,
    )
    .option(
      "--classifier-model <id>",
      `model id that classifies failures (default: the helper model's, or ${DEFAULT_CLASSIFIER_MODEL})`,
    )
    .option(
      "--fixer-model <id>",
      `model id that writes fixes (default: the helper model's, or ${DEFAULT_FIXER_MODEL})`,
    )
    .option(
      "--max-pages <n>",
      `docs pages to read, 1 to ${MAX_MAX_PAGES}`,
      String(DEFAULT_MAX_PAGES),
    )
    .option("-j, --concurrency <n>", `sandbox runs at the same time, 1 to ${MAX_CONCURRENCY}`, "2")
    .option("--min-pass-rate <rate>", "exit 1 if fewer runs than this pass, 0 to 1", "0")
    .option(...JSON_OPTION)
    .action(async (url: string, options: CheckOptions) => {
      const { deps, io } = ctx;
      const color = io.color ?? false;
      if (!/^https?:\/\//.test(url) || !HttpUrlSchema.safeParse(url).success) {
        throw new ShakedownError("INVALID_ARGUMENT", `expected an http(s) URL, not "${url}"`, {
          hint: "Pass the docs site's address, starting with https://, e.g. https://resend.com/docs",
        });
      }
      const smoke = options.smoke === true;
      const count = integer(
        "--tasks",
        options.tasks ?? String(smoke ? 1 : DEFAULT_TASK_COUNT),
        1,
        MAX_TASK_COUNT,
      );
      const maxPages = integer("--max-pages", options.maxPages, 1, MAX_MAX_PAGES);
      const concurrency = integer("--concurrency", options.concurrency, 1, MAX_CONCURRENCY);
      const budgetUsd = dollars(
        "--budget",
        options.budget ?? String(smoke ? 1 : DEFAULT_CHECK_BUDGET_USD),
      );
      const minPassRate = rate("--min-pass-rate", options.minPassRate ?? "0");
      const flagModels = options.models === undefined ? undefined : parseModelIds(options.models);
      const flagRepeats =
        options.repeats === undefined ? undefined : integer("--repeats", options.repeats, 1, 20);

      if (
        smoke &&
        (count !== 1 || (flagRepeats ?? 1) !== 1 || (flagModels?.length ?? 1) > 1 || options.judge)
      ) {
        throw new ShakedownError(
          "INVALID_ARGUMENT",
          "--smoke runs one task once with one model and no judge",
          {
            hint: "Remove --smoke for a full check, or omit conflicting --tasks, --repeats, --models or --judge options.",
          },
        );
      }
      const project = await deps.loadConfigOrDefaults({
        ...(options.config === undefined ? {} : { configPath: options.config }),
        defaultModel: { provider: "openrouter", id: DEFAULT_AGENT_MODEL },
      });
      const selected =
        flagModels === undefined
          ? project.config.models
          : modelsFromIds(flagModels, project.config.models);
      const models = smoke ? selected.slice(0, 1) : selected;
      // A smoke check must not fan out or require credentials for other agent models.
      const loaded = smoke
        ? {
            ...project,
            config: { ...project.config, models, agents: project.config.agents.slice(0, 1) },
          }
        : project;
      // A config's repeats was chosen by someone; the schema's default of 1 wasn't.
      const repeats = smoke
        ? 1
        : (flagRepeats ?? (loaded.fromFile ? loaded.config.repeats : DEFAULT_CHECK_REPEATS));
      const judge = !smoke && (options.judge ?? loaded.config.judge !== undefined);
      const analyze = !smoke && options.analyze !== false;
      const fix = analyze && options.fix !== false;
      const verify = fix && options.verify !== false;
      // Committed tasks (ADR 0076), pointed at <url> by the check.
      const available =
        options.tasksDir === undefined
          ? undefined
          : deps.loadTasks(
              options.tasksDir === true ? loaded.paths.tasksDir : resolve(options.tasksDir),
            );

      const committed = smoke ? available?.slice(0, 1) : available;
      const plan = {
        startUrl: url,
        loaded,
        models,
        repeats,
        count,
        budgetUsd,
        judge,
        analyze,
        fix,
        verify,
        maxPages,
        concurrency,
        ...(options.generatorModel === undefined ? {} : { generatorModel: options.generatorModel }),
        ...(options.classifierModel === undefined
          ? {}
          : { classifierModel: options.classifierModel }),
        ...(options.fixerModel === undefined ? {} : { fixerModel: options.fixerModel }),
        ...(committed === undefined ? {} : { tasks: committed }),
      };
      const envFile = deps.readEnvFile(dirname(loaded.path));
      if (options.dryRun) {
        printCheckPlan(ctx, plan, smoke, envFile);
        return;
      }
      const secrets = deps.resolveSecrets(
        loaded.config,
        process.env,
        envFile,
        dirname(loaded.path),
      );
      const helper = resolveHelper(loaded.config, secrets);
      // Proving tasks and running agents need Docker. Find out before paying for any model calls.
      await deps.dockerVersion();

      let pagesRead: number | undefined;
      if (smoke)
        io.stderr(
          "Smoke check: one attempt, no judge, analysis, fixes or verification. A single run cannot establish a pass rate.\n",
        );
      const outcome = await withLiveView(ctx, async (live) => {
        const uninstall = deps.installSignalCleanup({
          onSignal: () =>
            live.io.stderr("\nStopping: removing sandbox containers. Finished runs are saved.\n"),
        });
        try {
          return await deps.runCheckSession({
            ...plan,
            helper,
            secrets,
            onEvent: (event) => {
              if (event.type === "generation" && event.event.type === "docs") {
                pagesRead = event.event.pageMap.pages.length;
              }
              printCheckEvent(event, live, live.io.color ?? false);
            },
          });
        } finally {
          uninstall();
        }
      });
      io.stdout(
        formatCheckSummary(outcome.check, outcome.dir, color, {
          ...(outcome.analysis === undefined ? {} : { analysis: outcome.analysis }),
          ...(outcome.fixes === undefined ? {} : { fixes: outcome.fixes }),
          ...(outcome.experiments === undefined ? {} : { experiments: outcome.experiments }),
          ...(pagesRead === undefined ? {} : { pagesRead }),
          ...(committed === undefined ? {} : { committed: true }),
          durationMs: Date.now() - ctx.startedAt,
        }),
      );
      ctx.exitCode = checkExitCode(outcome.check, minPassRate);
      const setupOk =
        outcome.check.runs.some((run) => run.status !== "error") &&
        outcome.check.passRate !== null &&
        ctx.exitCode !== ExitCode.EnvironmentError;
      if (smoke) {
        io.stdout(
          setupOk
            ? "Setup worked. The task verdict is separate from setup.\n"
            : "Setup unconfirmed. Check the messages above and run shakedown doctor.\n",
        );
        // Preserve explicit options and the small budget. Don't echo credentials
        // or query strings from a private preview URL into the next command.
        const target = new URL(url);
        if (target.username || target.password || target.search || target.hash) {
          io.stdout("For a full check, rerun without --smoke and set --budget explicitly.\n");
        } else {
          const args = program.args.filter((arg) => arg !== "--smoke");
          if (options.budget === undefined) {
            const end = args.indexOf("--");
            args.splice(end < 0 ? args.length : end, 0, "--budget", String(budgetUsd));
          }
          io.stdout(
            `For a full check without --smoke: shakedown ${args.map(shellArg).join(" ")}\n`,
          );
        }
      }
      printJson(ctx, "check", {
        ...(smoke ? { smoke: true, setupOk } : {}),
        path: join(outcome.dir, CHECK_FILE),
        check: outcome.check,
        ...(outcome.analysis === undefined ? {} : { analysis: outcome.analysis.analysis }),
        ...(outcome.fixes === undefined ? {} : { fixes: outcome.fixes.records }),
        ...(outcome.experiments === undefined ? {} : { experiments: outcome.experiments.records }),
      });
    });
}

/** Quote a copyable argument for a POSIX shell, including paths containing spaces. */
function shellArg(value: string): string {
  return /^[a-zA-Z0-9_./:@,=-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

/** `a,b` → model ids, matched to the config's models by `modelsFromIds`. */
export function parseModelIds(value: string): string[] {
  const ids = value
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");
  if (ids.length === 0 || ids.length > MAX_MODELS || new Set(ids).size !== ids.length) {
    throw new ShakedownError(
      "INVALID_ARGUMENT",
      `--models must list 1 to ${MAX_MODELS} different model ids, comma-separated, not "${value}"`,
    );
  }
  return ids;
}

/** Prints one check event as a line on stderr; the live view draws runs itself. */
export function printCheckEvent(event: CheckSessionEvent, ctx: CliContext, color: boolean): void {
  if (event.type === "generation") printGenerationEvent(event.event, ctx, color);
  else if (event.type === "run") printRunEvent(event.event, ctx, color);
  else if (event.type === "analysis") printAnalysisEvent(event.event, ctx, color);
  else if (event.type === "fix") printFixEvent(event.event, ctx);
  else if (event.type === "verify") printVerifyEvent(event.event, ctx, color);
  else if (event.type === "verifying") {
    ctx.io.stderr(
      `\nMeasuring the fixes: their tasks with and without each · agents up to $${event.verifyUsd.toFixed(2)}\n`,
    );
  } else if (event.type === "fixing") {
    ctx.io.stderr(
      `\nWriting fixes for the top findings · fixer up to $${event.fixUsd.toFixed(2)}\n`,
    );
  } else if (event.type === "analyzing") {
    // No failed run means nothing to classify, so there's nothing to announce.
    if (event.failedRuns > 0) {
      ctx.io.stderr(
        `\nAnalyzing ${plural(event.failedRuns, "failed run")} · classifier up to $${event.analysisUsd.toFixed(2)}\n`,
      );
    }
  } else {
    const judge = event.judgeUsd > 0 ? ` · judge up to $${event.judgeUsd.toFixed(2)}` : "";
    ctx.io.stderr(
      `\nRunning agents: ${event.tasks} ${event.tasks === 1 ? "task" : "tasks"}, ` +
        `${event.runs} ${event.runs === 1 ? "run" : "runs"} · agents up to $${event.agentsUsd.toFixed(2)}${judge}\n`,
    );
  }
}

const percent = (x: number | null) => (x === null ? "n/a" : `${Math.round(x * 100)}%`);
const pages = (x: number | null) =>
  x === null ? "n/a" : `${x.toFixed(1)} docs ${x === 1 ? "page" : "pages"} a run`;

/** What the analysis, fixes and experiments add to check's summary, when they ran. */
export interface CheckSummaryExtras {
  analysis?: { analysis: CheckAnalysis; path: string };
  fixes?: { records: readonly FixRecord[]; path: string };
  experiments?: { records: readonly ExperimentRecord[]; path: string };
  /** How many docs pages the tasks were written from, when this run read the docs. */
  pagesRead?: number;
  /** The whole command's wall time. */
  durationMs?: number;
  /** The tasks were committed ones (--tasks-dir), not written by this check. */
  committed?: boolean;
}

/**
 * check's final summary (ADR 0048), most important first: the Shakedown Score,
 * each task's passes, the top 3 findings with their fix and measured lift,
 * then cost and time, then where everything was saved.
 */
export function formatCheckSummary(
  check: CheckSession,
  dir: string,
  color: boolean,
  extras: CheckSummaryExtras = {},
): string {
  const paint = (style: Parameters<typeof styleText>[0], text: string) =>
    color ? styleText(style, text, { validateStream: false }) : text;
  const cwd = process.cwd();
  const models = check.models.map((m) => m.id).join(", ");
  const lines = [
    "",
    `Checked ${check.startUrl} · ` +
      (extras.committed
        ? `${check.tasksAccepted} committed ${check.tasksAccepted === 1 ? "task" : "tasks"} · `
        : `${check.tasksAccepted} of ${check.tasksRequested} tasks written` +
          ((check.unproved?.length ?? 0) > 0
            ? `, ${check.unproved?.length} couldn't be proved from the docs · `
            : " · ")) +
      `${models} · ${check.repeats} ${check.repeats === 1 ? "repeat" : "repeats"}` +
      (check.judge ? " · judged" : ""),
  ];
  if (extras.analysis !== undefined) {
    lines.push(...scoreLines(extras.analysis.analysis.score, color));
  }
  const width = Math.max(0, ...check.tasks.map((t) => t.taskId.length));
  for (const task of check.tasks) {
    const counted = task.runs - task.error;
    const mark =
      counted === 0
        ? paint("magenta", "?")
        : task.pass === counted
          ? paint("green", "✓")
          : task.pass === 0
            ? paint("red", "✗")
            : paint("yellow", "~");
    const errors = task.error > 0 ? paint("magenta", ` · ${task.error} error`) : "";
    lines.push(
      `  ${mark} ${task.taskId.padEnd(width)}  ${task.pass}/${counted} pass · ${pages(task.docsPagesRead)}${errors}`,
    );
  }
  if (check.runs.length > 0) {
    const count = (status: string) => check.runs.filter((r) => r.status === status).length;
    const parts = (["pass", "fail", "incomplete", "error"] as const)
      .map((s) => [s, count(s)] as const)
      .filter(([, n]) => n > 0)
      .map(([s, n]) => `${n} ${s}`);
    lines.push(
      `${check.runs.length} ${check.runs.length === 1 ? "run" : "runs"}: ${parts.join(", ")} · ` +
        `pass rate ${percent(check.passRate)} · ${pages(check.docsPagesRead)}`,
    );
  }
  lines.push(...unprovedLines(check, paint));
  if (check.passedWithoutDocs > 0) {
    lines.push(
      paint(
        "yellow",
        `${check.passedWithoutDocs} ${check.passedWithoutDocs === 1 ? "pass" : "passes"} read no docs: ` +
          `the model may have known the API already, so ${check.passedWithoutDocs === 1 ? "it doesn't" : "they don't"} show the docs work.`,
      ),
    );
  }
  const leaky = check.tasks.filter((t) => (t.promptLeaks?.length ?? 0) > 0);
  if (leaky.length > 0) {
    lines.push(
      paint(
        "yellow",
        `${plural(leaky.length, "task")} ${leaky.length === 1 ? "names" : "name"} what the docs should teach, so a docs change there can't fail ${leaky.length === 1 ? "it" : "them"}: ` +
          `${leaky.map((t) => `${t.taskId} (${t.promptLeaks?.join(", ")})`).join("; ")}. Describe the goal in prompt.md instead.`,
      ),
    );
  }
  const narrow =
    extras.pagesRead === undefined ? undefined : narrowRead(check.startUrl, extras.pagesRead);
  if (narrow !== undefined) {
    lines.push(
      paint(
        "yellow",
        `The tasks were written from ${plural(extras.pagesRead ?? 0, "docs page")}, and only pages under ${narrow.scope} count as docs read. ` +
          `To check more of the docs: shakedown check ${narrow.widerUrl}`,
      ),
    );
  }
  if (check.skippedRuns > 0) {
    lines.push(paint("yellow", `${check.skippedRuns} not run: ${check.stopReason ?? "stopped"}`));
  }
  if (extras.analysis !== undefined) {
    lines.push(
      formatAnalysis(extras.analysis.analysis, {
        path: extras.analysis.path,
        color,
        limit: 3,
        score: false,
        record: false,
        ...(extras.fixes === undefined ? {} : { fixes: extras.fixes.records }),
        ...(extras.experiments === undefined ? {} : { experiments: extras.experiments.records }),
      }).trimEnd(),
    );
  }
  if (extras.fixes !== undefined) {
    lines.push(fixesLine(extras.fixes.records, extras.experiments?.records));
  }
  const c = check.costUsd;
  if (extras.analysis !== undefined || extras.fixes !== undefined) lines.push("");
  lines.push(
    `Cost $${c.total.toFixed(4)} of $${check.budgetUsd} · tasks $${c.generation.toFixed(4)} · ` +
      `agents $${c.agents.toFixed(4)}` +
      (check.judge ? ` · judge $${c.judge.toFixed(4)}` : "") +
      (c.analysis === undefined ? "" : ` · analysis $${c.analysis.toFixed(4)}`) +
      (c.fixes === undefined ? "" : ` · fixes $${c.fixes.toFixed(4)}`) +
      (c.verify === undefined ? "" : ` · experiments $${c.verify.toFixed(4)}`) +
      (extras.durationMs === undefined ? "" : ` · took ${duration(extras.durationMs)}`),
  );
  if (check.tasksAccepted > 0 && !extras.committed) {
    lines.push(
      paint(
        "dim",
        `Tasks: ${displayPath(join(dir, "tasks"), cwd)} (copy them into tasks/ to run them again with shakedown run)`,
      ),
    );
  }
  lines.push(paint("dim", `Record: ${displayPath(join(dir, CHECK_FILE), cwd)}`));
  if (extras.analysis !== undefined) {
    lines.push(paint("dim", `Analysis: ${displayPath(extras.analysis.path, cwd)}`));
  }
  if (extras.fixes !== undefined) {
    lines.push(paint("dim", `Fixes: ${displayPath(extras.fixes.path, cwd)}`));
  }
  if (extras.experiments !== undefined) {
    lines.push(paint("dim", `Experiments: ${displayPath(extras.experiments.path, cwd)}`));
  }
  if (check.runs.length > 0) {
    lines.push(
      "",
      `See every run, finding and fix in the dashboard: ${paint("bold", "shakedown view")}`,
    );
  }
  if (check.tasksAccepted === 0) {
    lines.push(
      "No task survived, so nothing was run. The generation record says why for each idea.",
    );
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Tasks the writer couldn't prove from the docs (ADR 0079). Agents never ran
 * them, so without these lines the docs mistakes behind them would show only
 * as "6 of 8 tasks written".
 */
export function unprovedLines(
  check: Pick<CheckSession, "unproved">,
  paint: (style: Parameters<typeof styleText>[0], text: string) => string,
): string[] {
  const unproved = check.unproved ?? [];
  if (unproved.length === 0) return [];
  const refused = unproved.filter((t) => t.refused !== undefined);
  const lines = [
    paint(
      "yellow",
      refused.length > 0
        ? `${plural(unproved.length, "task")} couldn't be proved from the docs. ${refused.length === unproved.length ? "For each" : `For ${refused.length}`}, the writer followed the docs and the API refused: the docs likely say something the API doesn't do.`
        : `${plural(unproved.length, "task")} couldn't be proved from the docs: the reference solution written from them failed.`,
    ),
  ];
  for (const t of unproved) {
    const where = t.docsPages.map((p) => new URL(p).pathname).join(", ");
    lines.push(
      `  ${paint("yellow", "!")} ${t.taskId ?? t.title}${where === "" ? "" : ` · ${where}`}`,
    );
    if (t.refused !== undefined) {
      const r = t.refused;
      lines.push(
        `    ${r.method} ${r.endpoint} → ${r.status}${r.code === undefined ? "" : ` ${r.code}`}: "${r.message}"`,
      );
    }
  }
  lines.push(
    paint(
      "dim",
      "  Not in the score: agents never ran these. The generation record has each solution's runs.",
    ),
  );
  return lines;
}

/** `45s`, `3m 05s`, `1h 02m`. */

/** How many fixes were proposed, and how many held up when measured. */
export function fixesLine(
  records: readonly FixRecord[],
  experiments?: readonly ExperimentRecord[],
): string {
  const proposed = records.filter((r) => r.status === "proposed").length;
  const fixes = `${proposed} ${proposed === 1 ? "fix" : "fixes"} proposed`;
  if (experiments === undefined) {
    return `${fixes}, not verified. See each in full with shakedown fix (cached, so free), and measure them with shakedown verify.`;
  }
  const measured = experiments.filter((r) => r.status === "measured");
  const improved = measured.filter((r) => r.outcome === "improved").length;
  return `${fixes} · ${measured.length} measured · ${improved} with a lift that holds across repeats. See each fix in full with shakedown fix.`;
}

/**
 * - 1 when no task survived, or the pass rate is below `--min-pass-rate`;
 * - 2 when the budget was spent writing tasks, before any run;
 * - 3 when every run hit an infrastructure error, or the provider refused the key;
 * - 0 otherwise. A low pass rate is check's finding, not a failure, unless asked.
 */
export function checkExitCode(check: CheckSession, minPassRate: number): ExitCode {
  if (check.tasksAccepted === 0) return ExitCode.TasksFailed;
  if (check.runs.length === 0) return ExitCode.UsageOrConfigError;
  const refused = check.stopReason?.startsWith("the model provider refused") ?? false;
  if (check.passRate === null || refused) return ExitCode.EnvironmentError;
  return check.passRate < minPassRate ? ExitCode.TasksFailed : ExitCode.Success;
}

export { duration };
