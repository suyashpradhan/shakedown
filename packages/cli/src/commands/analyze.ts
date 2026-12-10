import { dirname, join } from "node:path";
import { styleText } from "node:util";
import {
  type AnalysisEvent,
  type CheckAnalysis,
  createClassifier,
  DEFAULT_AGENT_MODEL,
  DEFAULT_CLASSIFIER_MODEL,
  type ExperimentRecord,
  experimentFor,
  type Finding,
  type FixRecord,
  type HelperModel,
  helperGateway,
  helperModelId,
  helperModelOf,
  resolveHelper,
  resolveModel,
  ShakedownError,
} from "@shakedownhq/core";
import type { Command } from "commander";
import type { CliContext } from "../context.js";
import { ExitCode } from "../exit-codes.js";
import { JSON_OPTION, printJson } from "../json.js";
import { fixLine } from "./fix.js";
import { dollars } from "./generate.js";
import { displayPath } from "./run.js";
import { liftLine } from "./verify.js";

// `shakedown analyze [checkId]` (ADR 0040): a check's runs summarized, the
// failures classified (rules first, then a model reading the docs) and grouped
// into findings by where their fix goes. Saved as the check's analysis.json.

export const DEFAULT_ANALYZE_BUDGET_USD = 1;

interface AnalyzeOptions {
  config?: string;
  model?: string;
  budget?: string;
}

export function registerAnalyze(program: Command, ctx: CliContext): void {
  program
    .command("analyze")
    .description("find out why a check's runs failed, grouped into findings by where to fix them")
    .argument("[checkId]", "which check (default: the newest)")
    .option(
      "-c, --config <path>",
      "config file to use (default: the shakedown.config file here, if any)",
    )
    .option(
      "--model <id>",
      `model id that classifies failures, at the helper model's provider (default: the helper model's, or ${DEFAULT_CLASSIFIER_MODEL})`,
    )
    .option(
      "--budget <usd>",
      "spend limit for classifying failures",
      String(DEFAULT_ANALYZE_BUDGET_USD),
    )
    .option(...JSON_OPTION)
    .action(async (id: string | undefined, options: AnalyzeOptions) => {
      const { deps, io } = ctx;
      const color = io.color ?? false;
      const budgetUsd = dollars("--budget", options.budget ?? String(DEFAULT_ANALYZE_BUDGET_USD));
      const loaded = await deps.loadConfigOrDefaults({
        ...(options.config === undefined ? {} : { configPath: options.config }),
        defaultModel: { provider: "openrouter", id: DEFAULT_AGENT_MODEL },
      });
      const dir = deps.findCheck(loaded.paths.outDir, id);
      const check = deps.readCheck(dir);

      const secrets = deps.resolveSecrets(
        loaded.config,
        process.env,
        deps.readEnvFile(dirname(loaded.path)),
        dirname(loaded.path),
      );
      const keyName = resolveModel(helperModelOf(loaded.config).model).keyEnv;
      let helper: HelperModel | undefined;
      try {
        helper = resolveHelper(loaded.config, secrets);
      } catch (error) {
        if (!(error instanceof ShakedownError && error.code === "MISSING_SECRET")) throw error;
      }
      const model =
        helper === undefined
          ? (options.model ?? DEFAULT_CLASSIFIER_MODEL)
          : helperModelId(helper, options.model, DEFAULT_CLASSIFIER_MODEL);
      const cwd = process.cwd();
      io.stderr(
        `Analyzing ${displayPath(dir, cwd)} · ${check.runs.length} ${check.runs.length === 1 ? "run" : "runs"}` +
          (helper === undefined
            ? ` · ${keyName} not set: only the rules run\n`
            : ` · ${model} up to $${budgetUsd.toFixed(2)}\n`),
      );
      const { analysis, path } = await deps.analyzeCheck({
        outDir: loaded.paths.outDir,
        checkDir: dir,
        check,
        classify: createClassifier({
          llm:
            helper === undefined
              ? undefined
              : helperGateway(helper, {
                  maxUsd: budgetUsd,
                  cacheDir: join(loaded.paths.outDir, "cache", "llm"),
                }),
          model,
        }),
        classifierModel: helper === undefined ? null : model,
        onEvent: (event) => printAnalysisEvent(event, ctx, color),
      });
      io.stdout(formatAnalysis(analysis, { path, color }));
      ctx.exitCode = ExitCode.Success;
      printJson(ctx, "analyze", { path, analysis });
    });
}

export function printAnalysisEvent(event: AnalysisEvent, ctx: CliContext, color: boolean): void {
  if (event.type === "summarized") {
    if (event.unreadable > 0) {
      ctx.io.stderr(
        paint(
          color,
          "yellow",
          `  ${event.unreadable} ${event.unreadable === 1 ? "run" : "runs"} couldn't be read\n`,
        ),
      );
    }
    return;
  }
  const c = event.classification;
  const head = `  [${event.done}/${event.of}] ${c.runId}: `;
  ctx.io.stderr(
    c.status === "classified"
      ? `${head}${c.category} (${c.source === "rule" ? `rule ${c.rule ?? ""}` : `model, ${c.confidence}`})\n`
      : paint(color, "yellow", `${head}not classified: ${c.reason}\n`),
  );
}

function paint(color: boolean, style: Parameters<typeof styleText>[0], text: string): string {
  return color ? styleText(style, text, { validateStream: false }) : text;
}

/**
 * The Shakedown Score, then what it left out and why (ADR 0047). Analyses
 * saved before the score existed show nothing.
 */
export function scoreLines(score: CheckAnalysis["score"], color: boolean): string[] {
  if (score === undefined) return [];
  if (score === null)
    return [paint(color, "yellow", "Shakedown Score n/a: no run could be counted")];
  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  // "10 passed: 1 cleanly, 9 after a wrong request first (each counts 3/4)".
  const worked = score.workedAround ?? 0;
  const clean = score.passed - score.guessed - worked;
  const kinds = [
    clean > 0 && clean < score.passed ? `${clean} cleanly` : "",
    score.guessed > 0 ? `${score.guessed} after a wrong request first (each counts 3/4)` : "",
    worked > 0 ? `${worked} by working around wrong docs (each counts 1/2)` : "",
  ].filter((k) => k !== "");
  const lines = [
    `${paint(color, "bold", `Shakedown Score ${score.value}/100`)} · ` +
      `${plural(score.counted, "run")} counted · ${score.passed} passed` +
      (kinds.length > 0 ? `: ${kinds.join(", ")}` : ""),
  ];
  const out = score.leftOut;
  const parts = [
    out.errors > 0 ? `${plural(out.errors, "infrastructure error")}` : "",
    out.taskDefect > 0 ? `${out.taskDefect} blamed on the task` : "",
    out.environment > 0 ? `${out.environment} blamed on Shakedown's sandbox` : "",
  ].filter((p) => p !== "");
  if (parts.length > 0) {
    lines.push(paint(color, "dim", `  Left out: ${parts.join(", ")}`));
  }
  if (score.unclassified > 0) {
    lines.push(
      paint(
        color,
        "yellow",
        `  ${plural(score.unclassified, "failed run")} not classified, so counted against the score`,
      ),
    );
  }
  if (score.models.length > 1) {
    lines.push(
      paint(
        color,
        "dim",
        `  By model: ${score.models.map((m) => `${m.model} ${m.value}`).join(" · ")}`,
      ),
    );
  }
  return lines;
}

export function describeTarget(finding: Finding): string {
  const t = finding.target;
  switch (t.kind) {
    case "docs_page":
      return t.url;
    case "unlocated":
      return `no page named · task ${t.taskId}`;
    case "task":
      return `task ${t.taskId}`;
    case "setup":
      // A rejected key is the project's own key, not Shakedown's (ADR 0083).
      return t.rule === "rejected_key"
        ? "the project's key (rejected_key)"
        : `Shakedown's setup (${t.rule})`;
  }
}

/**
 * The findings, most runs first, with what was classified and how. `limit`
 * shows only the top few (check's summary shows three).
 */
export function formatAnalysis(
  analysis: CheckAnalysis,
  options: {
    path: string;
    color: boolean;
    limit?: number;
    heading?: boolean;
    /** Each finding's fix, shown in one line under it. */
    fixes?: readonly FixRecord[];
    /** Each fix's experiment, shown in one line under the fix. */
    experiments?: readonly ExperimentRecord[];
    /** Show the Shakedown Score first. Default true; check's summary shows it at its top instead. */
    score?: boolean;
    /** End with the record's path. Default true; check's summary lists every path at its end. */
    record?: boolean;
  },
): string {
  const { color } = options;
  const classified = analysis.classifications.filter((c) => c.status === "classified");
  const byRule = classified.filter((c) => c.source === "rule").length;
  const skipped = analysis.classifications.filter((c) => c.status === "skipped");
  const lines: string[] = [];
  if (options.heading !== false) lines.push("");
  if (options.score !== false) lines.push(...scoreLines(analysis.score, color));
  lines.push(
    `${analysis.summaries.length} ${analysis.summaries.length === 1 ? "run" : "runs"} · ` +
      `${analysis.classifications.length} failed: ${byRule} by rule, ${classified.length - byRule} by model` +
      (skipped.length > 0 ? `, ${skipped.length} not classified` : "") +
      ` · $${analysis.costUsd.toFixed(4)}` +
      (analysis.docsShown ? "" : " · no docs page map, so the model couldn't read the docs"),
  );
  const probed = analysis.summaries.filter((s) => (s.http.specProbes ?? 0) > 0).length;
  if (probed > 0) {
    lines.push(
      paint(
        color,
        "dim",
        `Tip: in ${probed} of ${analysis.summaries.length} runs agents first looked for an OpenAPI spec or API index (/openapi.json, /api-docs…) and found none. ` +
          "Publishing one, or linking it from the docs, saves them the search. Those requests don't lower the score.",
      ),
    );
  }
  if (analysis.findings.length === 0) {
    lines.push(analysis.classifications.length === 0 ? "No run failed." : "No findings.");
  } else {
    const shown = analysis.findings.slice(0, options.limit ?? analysis.findings.length);
    const more = analysis.findings.length - shown.length;
    lines.push(
      options.limit === undefined || more === 0
        ? "Findings, most runs first:"
        : `Top ${shown.length} of ${analysis.findings.length} findings:`,
    );
    shown.forEach((f, i) => {
      const low =
        f.confidence.low > 0 ? paint(color, "yellow", ` · ${f.confidence.low} low confidence`) : "";
      lines.push(
        `  ${i + 1}. ${paint(color, "bold", f.category)} · ${describeTarget(f)}${low}`,
        `     ${f.title}`,
        paint(
          color,
          "dim",
          `     ${f.tasks.map((t) => `${t.failedRuns}${t.totalRuns === undefined ? "" : `/${t.totalRuns}`} runs of ${t.taskId}`).join(", ")} · ${f.id}`,
        ),
      );
      const fix = options.fixes?.find((r) => r.findingId === f.id);
      if (fix !== undefined) {
        lines.push(
          paint(color, fix.status === "proposed" ? "green" : "dim", `     ${fixLine(fix)}`),
        );
        const experiment =
          fix.status === "proposed" ? experimentFor(fix, options.experiments) : undefined;
        if (experiment !== undefined) {
          const style =
            experiment.status !== "measured"
              ? "dim"
              : experiment.outcome === "improved"
                ? "green"
                : experiment.outcome === "worse"
                  ? "red"
                  : "yellow";
          lines.push(paint(color, style, `     ${liftLine(experiment)}`));
        }
      }
    });
    if (analysis.findings.some((f) => f.category === "docs_contradict_code")) {
      lines.push(
        paint(
          color,
          "yellow",
          "docs_contradict_code means agents passed by reading the code, because the docs disagree with it: fix the page.",
        ),
      );
    }
    if (analysis.findings.some((f) => f.category === "task_defect")) {
      lines.push(
        paint(
          color,
          "yellow",
          "task_defect means the test was wrong, not the docs: fix or drop the task.",
        ),
      );
    }
  }
  if (skipped.length > 0) {
    const reasons = [...new Set(skipped.map((s) => s.reason))];
    lines.push(paint(color, "yellow", `Not classified: ${reasons.join("; ")}`));
  }
  for (const u of analysis.unreadable) {
    lines.push(paint(color, "yellow", `Couldn't read ${u.runId}: ${u.reason}`));
  }
  if (options.record !== false) {
    lines.push(paint(color, "dim", `Record: ${displayPath(options.path, process.cwd())}`));
  }
  return `${lines.join("\n")}\n`;
}
