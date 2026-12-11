import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  type CheckRun,
  type CheckSession,
  CheckSessionSchema,
  type CheckTaskSummary,
  DEFAULT_JUDGE_MODEL,
  type Generation,
  HttpUrlSchema,
  type Model,
  SCHEMA_VERSION,
  ShakedownError,
  type UnprovedTask,
} from "@shakedownhq/schemas";
import { throwIfAborted } from "../abort.js";
import { type AnalysisEvent, analyzeCheck, type CheckAnalysisResult } from "../analyze/analysis.js";
import { createClassifier, DEFAULT_CLASSIFIER_MODEL } from "../analyze/classifier.js";
import { writeAtomic } from "../atomic-write.js";
import type { LoadedConfig } from "../config.js";
import {
  type CheckExperimentsResult,
  type VerifyEvent,
  verifyCheck,
} from "../experiment/verify.js";
import { createFixer, DEFAULT_FIXER_MODEL } from "../fix/fixer.js";
import { type CheckFixesResult, type FixEvent, fixCheck } from "../fix/fixes.js";
import {
  type GenerationEvent,
  newGenerationId,
  type RunGenerationOptions,
  runGeneration,
} from "../generate/generation.js";
import { DEFAULT_GENERATOR_MODEL } from "../generate/generator.js";
import { type HelperModel, helperGateway, helperModelId, productKeys } from "../helper-model.js";
import { createJudge } from "../judge/judge.js";
import { publicModel } from "../model-providers.js";
import {
  type FinishedRun,
  type RunAllOptions,
  type RunAllResult,
  type RunEvent,
  runAll,
} from "../orchestrator.js";
import { RunStore } from "../run-store.js";
import type { ResolvedSecret } from "../secrets.js";
import { loadTask, type Task } from "../tasks.js";
import { type RecordCommittedTasksOptions, recordCommittedTasks } from "./committed.js";
import { docsPagesRead } from "./docs-reads.js";
import { unprovedTasks } from "./unproved.js";

// `shakedown check <url>` (ADR 0034): write tasks from the docs, run agents on
// them, sum up the verdicts, analyse the failures (ADR 0040), propose fixes
// for the top findings (ADR 0041) and measure each fix's lift (ADR 0042).
//
//   <outDir>/checks/<checkId>/
//     check.json        what was run and what it adds up to
//     analysis.json     summaries, classifications and findings (unless --no-analyze)
//     fixes.json        fixes for the top findings (unless --no-fix)
//     experiments.json  each fix's measured lift (unless --no-verify)
//     tasks/<id>/       the tasks this check wrote; ./tasks is left alone
//
// The generation record stays under <outDir>/generated/ and the runs under
// <outDir>/runs/, where `generate` and `run` keep theirs.

export const CHECKS_DIR = "checks";
export const CHECK_FILE = "check.json";
/** The agent's model when neither --models nor a config names one. */
export const DEFAULT_AGENT_MODEL = "anthropic/claude-haiku-5.5";
export const DEFAULT_CHECK_BUDGET_USD = 5;
export const DEFAULT_CHECK_REPEATS = 3;
/** The judge's share of what's left after writing the tasks. */
export const JUDGE_BUDGET_SHARE = 0.25;
/** The classifier's share of what's left after writing the tasks (ADR 0040). */
export const ANALYSIS_BUDGET_SHARE = 0.1;
/** The fixer's share of what's left after writing the tasks (ADR 0041). */
export const FIX_BUDGET_SHARE = 0.1;
/** Fixable findings `check` writes fixes for; `shakedown fix` writes the rest. */
export const CHECK_FIX_LIMIT = 3;
/** The experiments' share of what's left after writing the tasks (ADR 0042). */
export const VERIFY_BUDGET_SHARE = 0.25;

export type CheckSessionEvent =
  | { type: "generation"; event: GenerationEvent }
  /** The tasks are written; the agents are about to run on them. */
  | { type: "running"; tasks: number; runs: number; agentsUsd: number; judgeUsd: number }
  | { type: "run"; event: RunEvent }
  /**
   * The runs are done; their failures are about to be analysed. `failedRuns`
   * may be 0: the score is still worked out, without calling the classifier.
   */
  | { type: "analyzing"; analysisUsd: number; failedRuns: number }
  | { type: "analysis"; event: AnalysisEvent }
  /** The findings are saved; fixes for the top ones are about to be written. */
  | { type: "fixing"; fixUsd: number }
  | { type: "fix"; event: FixEvent }
  /** The fixes are saved; experiments on them are about to run. */
  | { type: "verifying"; verifyUsd: number }
  | { type: "verify"; event: VerifyEvent };

export interface RunCheckSessionOptions {
  startUrl: string;
  /** The project's config, or defaults. Its `budget` and `judge` limits still apply. */
  loaded: LoadedConfig;
  /** The model Shakedown's own calls use: writing tasks, the judge, the analysis, fixes (ADR 0070). */
  helper: HelperModel;
  /** Every resolved secret: the models' keys and the keys tasks may use. */
  secrets: readonly ResolvedSecret[];
  /** The whole check's spend limit: writing tasks, the agents and the judge. */
  budgetUsd: number;
  models: readonly Model[];
  repeats: number;
  judge: boolean;
  /** Summarize, classify and group the runs' failures at the end (ADR 0040). */
  analyze: boolean;
  /** Propose fixes for the top findings after the analysis (ADR 0041). Needs `analyze`. */
  fix: boolean;
  /** Measure each proposed fix's lift by re-running its tasks (ADR 0042). Needs `fix`. */
  verify: boolean;
  /** Runs per task, model and arm in an experiment. Default VERIFY_REPEATS. */
  verifyRepeats?: number;
  generatorModel?: string;
  classifierModel?: string;
  fixerModel?: string;
  /** Tasks to aim for. */
  count?: number;
  /**
   * Committed tasks to run instead of writing new ones (ADR 0076): pointed at
   * `startUrl`'s origin, with no model call before the agents.
   */
  tasks?: readonly Task[];
  maxPages?: number;
  concurrency?: number;
  onEvent?: (event: CheckSessionEvent) => void;
  /**
   * Stops the check wherever it is: model calls are cancelled, agent runs
   * stopped and their containers removed, and runCheckSession throws ABORTED.
   * What was saved before (finished runs, and check.json once written) stays.
   */
  signal?: AbortSignal;
  labels?: RunAllOptions["labels"];
  docker?: RunAllOptions["docker"];
  now?: () => Date;
  /** Stand-ins for tests. */
  runGeneration?: (options: RunGenerationOptions) => ReturnType<typeof runGeneration>;
  readDocs?: RecordCommittedTasksOptions["readDocs"];
  runAll?: (options: RunAllOptions) => Promise<RunAllResult>;
  createJudge?: typeof createJudge;
  createClassifier?: typeof createClassifier;
  createFixer?: typeof createFixer;
}

export interface CheckSessionResult {
  check: CheckSession;
  /** `<outDir>/checks/<checkId>/` */
  dir: string;
  /** Absent when analysis was off or no run finished. */
  analysis?: CheckAnalysisResult;
  /** Absent when fixes were off or nothing was found. */
  fixes?: CheckFixesResult;
  /** Absent when verifying was off or no fix was proposed. */
  experiments?: CheckExperimentsResult;
}

/**
 * How the budget left after writing tasks is split: the judge (when on) gets
 * a quarter, the classifier (when on) a tenth, the fixer (when on, after an
 * analysis) a tenth, the experiments (when on, after fixes) a quarter, the
 * agents the rest. The config's own limits still cap the agents and the judge.
 */
export function splitBudget(options: {
  totalUsd: number;
  generationUsd: number;
  judge: boolean;
  analyze: boolean;
  fix: boolean;
  verify: boolean;
  agentsLimitUsd: number;
  judgeLimitUsd?: number;
}): {
  agentsUsd: number;
  judgeUsd: number;
  analysisUsd: number;
  fixUsd: number;
  verifyUsd: number;
} {
  const left = Math.max(0, options.totalUsd - options.generationUsd);
  const judgeUsd = options.judge
    ? Math.min(left * JUDGE_BUDGET_SHARE, options.judgeLimitUsd ?? Number.POSITIVE_INFINITY)
    : 0;
  const analysisUsd = options.analyze ? left * ANALYSIS_BUDGET_SHARE : 0;
  const fixUsd = options.analyze && options.fix ? left * FIX_BUDGET_SHARE : 0;
  const verifyUsd = fixUsd > 0 && options.verify ? left * VERIFY_BUDGET_SHARE : 0;
  return {
    agentsUsd: Math.min(left - judgeUsd - analysisUsd - fixUsd - verifyUsd, options.agentsLimitUsd),
    judgeUsd,
    analysisUsd,
    fixUsd,
    verifyUsd,
  };
}

/**
 * @throws ShakedownError `INVALID_ARGUMENT` for a start URL that isn't http(s)
 * @throws ShakedownError as `runGeneration` and `runAll` do: `DOCS_UNREADABLE`,
 *   `LLM_FAILED`, `BUDGET_EXCEEDED` (before any task was proved),
 *   `DOCKER_UNAVAILABLE`, `IMAGE_BUILD_FAILED`
 */
export async function runCheckSession(
  options: RunCheckSessionOptions,
): Promise<CheckSessionResult> {
  const { loaded, budgetUsd } = options;
  const now = options.now ?? (() => new Date());
  const emit = options.onEvent ?? (() => {});
  const startedAt = now();
  if (!HttpUrlSchema.safeParse(options.startUrl).success) {
    throw new ShakedownError("INVALID_ARGUMENT", `not an http(s) URL: ${options.startUrl}`, {
      hint: "Give the full address of your docs, e.g. https://example.com/docs",
    });
  }
  const checkId = newGenerationId(new URL(options.startUrl).hostname, startedAt);
  // Created when there's something to put in it: a check whose docs can't be
  // read leaves no empty folder behind.
  const dir = join(loaded.paths.outDir, CHECKS_DIR, checkId);
  const tasksDir = join(dir, "tasks");
  const cacheDir = join(loaded.paths.outDir, "cache", "llm");
  const docker = options.docker === undefined ? {} : { docker: options.docker };
  const labels = options.labels === undefined ? {} : { labels: options.labels };
  const signal = options.signal === undefined ? {} : { signal: options.signal };
  throwIfAborted(options.signal);

  // 1. Tasks: the committed ones, or new ones proved by their reference
  // solutions. Generation may use the whole budget.
  const committed =
    options.tasks === undefined
      ? undefined
      : await recordCommittedTasks({
          startUrl: options.startUrl,
          loaded,
          tasks: options.tasks,
          tasksDir,
          ...(options.maxPages === undefined ? {} : { maxPages: options.maxPages }),
          ...signal,
          now,
          ...(options.readDocs === undefined ? {} : { readDocs: options.readDocs }),
        });
  const { generation } =
    committed ??
    (await (options.runGeneration ?? runGeneration)({
      startUrl: options.startUrl,
      loaded,
      llm: helperGateway(options.helper, { maxUsd: budgetUsd, cacheDir, ...signal }),
      keys: productKeys(loaded.config, options.secrets),
      tasksDir,
      model: helperModelId(options.helper, options.generatorModel, DEFAULT_GENERATOR_MODEL),
      ...(options.count === undefined ? {} : { count: options.count }),
      ...(options.maxPages === undefined ? {} : { maxPages: options.maxPages }),
      ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
      onEvent: (event) => emit({ type: "generation", event }),
      ...labels,
      ...docker,
      ...signal,
    }));
  throwIfAborted(options.signal);
  const tasks =
    committed?.tasks ??
    generation.tasks.flatMap((t) =>
      t.status === "accepted" && t.taskDir !== undefined ? [loadTask(t.taskDir)] : [],
    );

  // 2. The agents on those tasks, with what's left.
  const { agentsUsd, judgeUsd, analysisUsd, fixUsd, verifyUsd } = splitBudget({
    totalUsd: budgetUsd,
    generationUsd: generation.costUsd,
    judge: options.judge,
    analyze: options.analyze,
    fix: options.fix,
    verify: options.verify,
    agentsLimitUsd: loaded.config.budget.maxUsdTotal,
    ...(loaded.config.judge === undefined ? {} : { judgeLimitUsd: loaded.config.judge.maxUsd }),
  });
  const planned = tasks.length * options.models.length * options.repeats;
  let result: RunAllResult = { runs: [], skipped: planned, totalCostUsd: 0, totalJudgeCostUsd: 0 };
  if (tasks.length > 0 && agentsUsd <= 0) {
    result.stopReason = `the budget of $${budgetUsd} was spent writing the tasks ($${generation.costUsd.toFixed(4)})`;
  } else if (tasks.length > 0) {
    emit({ type: "running", tasks: tasks.length, runs: planned, agentsUsd, judgeUsd });
    const forRuns: LoadedConfig = {
      ...loaded,
      config: {
        ...loaded.config,
        models: [...options.models],
        repeats: options.repeats,
        budget: {
          maxUsdTotal: agentsUsd,
          maxUsdPerRun: Math.min(loaded.config.budget.maxUsdPerRun, agentsUsd),
        },
      },
    };
    const judge =
      options.judge && judgeUsd > 0
        ? (options.createJudge ?? createJudge)({
            llm: helperGateway(options.helper, { maxUsd: judgeUsd, cacheDir, ...signal }),
            model: helperModelId(options.helper, loaded.config.judge?.model, DEFAULT_JUDGE_MODEL),
          })
        : undefined;
    result = await (options.runAll ?? runAll)({
      loaded: forRuns,
      tasks,
      secrets: options.secrets,
      wholeBudgetUsd: budgetUsd,
      ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
      ...(judge === undefined ? {} : { judge }),
      onEvent: (event) => emit({ type: "run", event }),
      ...labels,
      ...docker,
      ...signal,
    });
  }
  throwIfAborted(options.signal);

  // 3. What it adds up to, in code.
  const store = new RunStore(loaded.paths.outDir);
  const runs = result.runs.map((run) => checkRun(run, store, generation.startUrl));
  const check = CheckSessionSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    checkId,
    startUrl: generation.startUrl,
    startedAt: startedAt.toISOString(),
    endedAt: now().toISOString(),
    generationId: generation.generationId,
    tasksRequested: generation.requested,
    tasksAccepted: tasks.length,
    ...unprovedField(committed === undefined ? unprovedTasks(generation, loaded.paths.outDir) : []),
    models: options.models.map(publicModel),
    repeats: options.repeats,
    judge: options.judge,
    budgetUsd,
    costUsd: {
      generation: generation.costUsd,
      agents: result.totalCostUsd,
      judge: result.totalJudgeCostUsd,
      total: generation.costUsd + result.totalCostUsd + result.totalJudgeCostUsd,
    },
    runs,
    tasks: tasks.map((task) => summarizeTask(task, generation, runs)),
    ...summarize(runs),
    skippedRuns: result.skipped,
    ...(result.stopReason === undefined ? {} : { stopReason: result.stopReason }),
  });
  mkdirSync(dir, { recursive: true });
  writeAtomic(join(dir, CHECK_FILE), `${JSON.stringify(check, null, 2)}\n`);
  if (!options.analyze || runs.length === 0) return { check, dir };

  // 4. Why runs failed. check.json is already saved, so a failure here loses no verdicts.
  const failedRuns = runs.filter((r) => r.status === "fail" || r.status === "incomplete").length;
  emit({ type: "analyzing", analysisUsd, failedRuns });
  const classifierModel = helperModelId(
    options.helper,
    options.classifierModel,
    DEFAULT_CLASSIFIER_MODEL,
  );
  const analysis = await analyzeCheck({
    outDir: loaded.paths.outDir,
    checkDir: dir,
    check,
    // Analysis runs only after agents did, so its share is never empty here.
    classify: (options.createClassifier ?? createClassifier)({
      llm: helperGateway(options.helper, { maxUsd: analysisUsd, cacheDir, ...signal }),
      model: classifierModel,
    }),
    classifierModel,
    onEvent: (event) => emit({ type: "analysis", event }),
    now,
  });
  const analysed = CheckSessionSchema.parse({
    ...check,
    costUsd: {
      ...check.costUsd,
      analysis: analysis.analysis.costUsd,
      total: check.costUsd.total + analysis.analysis.costUsd,
    },
  });
  writeAtomic(join(dir, CHECK_FILE), `${JSON.stringify(analysed, null, 2)}\n`);
  throwIfAborted(options.signal);
  if (!options.fix || analysis.analysis.findings.length === 0) {
    return { check: analysed, dir, analysis };
  }

  // 5. Fixes for the top findings. The analysis is saved, so a failure here loses no findings.
  emit({ type: "fixing", fixUsd });
  const fixes = await fixCheck({
    outDir: loaded.paths.outDir,
    checkDir: dir,
    check: analysed,
    analysis: analysis.analysis,
    fix: (options.createFixer ?? createFixer)({
      llm: helperGateway(options.helper, { maxUsd: fixUsd, cacheDir, ...signal }),
      model: helperModelId(options.helper, options.fixerModel, DEFAULT_FIXER_MODEL),
    }),
    limit: CHECK_FIX_LIMIT,
    onEvent: (event) => emit({ type: "fix", event }),
    now,
  });
  const fixCost = fixes.records.reduce((sum, r) => sum + ("costUsd" in r ? r.costUsd : 0), 0);
  const fixed = CheckSessionSchema.parse({
    ...analysed,
    costUsd: { ...analysed.costUsd, fixes: fixCost, total: analysed.costUsd.total + fixCost },
  });
  writeAtomic(join(dir, CHECK_FILE), `${JSON.stringify(fixed, null, 2)}\n`);
  throwIfAborted(options.signal);
  if (!options.verify || !fixes.records.some((r) => r.status === "proposed")) {
    return { check: fixed, dir, analysis, fixes };
  }

  // 6. Each fix's lift, measured. The fixes are saved, so a failure here loses none.
  emit({ type: "verifying", verifyUsd });
  const experiments = await verifyCheck({
    outDir: loaded.paths.outDir,
    checkDir: dir,
    check: fixed,
    analysis: analysis.analysis,
    fixes: fixes.fixes,
    loaded,
    secrets: options.secrets,
    budgetUsd: verifyUsd,
    limit: CHECK_FIX_LIMIT,
    ...(options.verifyRepeats === undefined ? {} : { repeats: options.verifyRepeats }),
    ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
    ...(options.runAll === undefined ? {} : { runAll: options.runAll }),
    onEvent: (event) => emit({ type: "verify", event }),
    now,
    ...labels,
    ...docker,
    ...signal,
  });
  throwIfAborted(options.signal);
  const verified = CheckSessionSchema.parse({
    ...fixed,
    costUsd: {
      ...fixed.costUsd,
      verify: experiments.costUsd,
      total: fixed.costUsd.total + experiments.costUsd,
    },
  });
  writeAtomic(join(dir, CHECK_FILE), `${JSON.stringify(verified, null, 2)}\n`);
  return { check: verified, dir, analysis, fixes, experiments };
}

function checkRun(run: FinishedRun, store: RunStore, docsUrl: string): CheckRun {
  return {
    runId: run.runId,
    taskId: run.run.task.manifest.id,
    model: publicModel(run.run.model),
    status: run.verdict.status,
    docsPagesRead: docsPagesRead(store.readHttp(run.runId), docsUrl),
  };
}

/** Pass rate and docs read over runs that didn't hit an infrastructure error. */
export function summarize(
  runs: readonly CheckRun[],
): Pick<CheckSession, "passRate" | "docsPagesRead" | "passedWithoutDocs"> {
  const counted = runs.filter((r) => r.status !== "error");
  const passed = counted.filter((r) => r.status === "pass");
  return {
    passRate: counted.length === 0 ? null : passed.length / counted.length,
    docsPagesRead:
      counted.length === 0
        ? null
        : counted.reduce((sum, r) => sum + r.docsPagesRead, 0) / counted.length,
    passedWithoutDocs: passed.filter((r) => r.docsPagesRead === 0).length,
  };
}

function summarizeTask(
  task: Task,
  generation: Generation,
  runs: readonly CheckRun[],
): CheckTaskSummary {
  const id = task.manifest.id;
  const mine = runs.filter((r) => r.taskId === id);
  const count = (status: CheckRun["status"]) => mine.filter((r) => r.status === status).length;
  const record = generation.tasks.find((t) => t.taskId === id);
  const leaks = record?.promptLeaks ?? [];
  return {
    taskId: id,
    title: record?.title ?? task.manifest.title,
    runs: mine.length,
    pass: count("pass"),
    fail: count("fail"),
    incomplete: count("incomplete"),
    error: count("error"),
    ...summarize(mine),
    ...(leaks.length === 0 ? {} : { promptLeaks: leaks }),
  };
}

/** `unproved` when there is any: absent otherwise, as in checks from before it existed. */
function unprovedField(unproved: UnprovedTask[]): { unproved?: UnprovedTask[] } {
  return unproved.length > 0 ? { unproved } : {};
}
