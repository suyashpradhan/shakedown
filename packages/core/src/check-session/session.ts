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
} from "@shakedown-dev/schemas";
import { writeAtomic } from "../atomic-write.js";
import type { LoadedConfig } from "../config.js";
import {
  type GenerationEvent,
  newGenerationId,
  type RunGenerationOptions,
  runGeneration,
} from "../generate/generation.js";
import { createJudge } from "../judge/judge.js";
import { LlmGateway } from "../llm-gateway.js";
import {
  type FinishedRun,
  type RunAllOptions,
  type RunAllResult,
  type RunEvent,
  runAll,
} from "../orchestrator.js";
import { RunStore } from "../run-store.js";
import type { ResolvedSecret, Secret } from "../secrets.js";
import { loadTask, type Task } from "../tasks.js";
import { docsPagesRead } from "./docs-reads.js";

// `shakedown check <url>` (ADR 0034): write tasks from the docs, run agents on
// them, and sum up the verdicts. No findings or fixes yet (Phase 3).
//
//   <outDir>/checks/<checkId>/
//     check.json        what was run and what it adds up to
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

export type CheckSessionEvent =
  | { type: "generation"; event: GenerationEvent }
  /** The tasks are written; the agents are about to run on them. */
  | { type: "running"; tasks: number; runs: number; agentsUsd: number; judgeUsd: number }
  | { type: "run"; event: RunEvent };

export interface RunCheckSessionOptions {
  startUrl: string;
  /** The project's config, or defaults. Its `budget` and `judge` limits still apply. */
  loaded: LoadedConfig;
  /** The OpenRouter key: generation, the agents and the judge all use it. */
  modelKey: Secret;
  /** Every resolved secret: the model key and the keys tasks may use. */
  secrets: readonly ResolvedSecret[];
  /** The whole check's spend limit: writing tasks, the agents and the judge. */
  budgetUsd: number;
  models: readonly Model[];
  repeats: number;
  judge: boolean;
  generatorModel?: string;
  /** Tasks to aim for. */
  count?: number;
  maxPages?: number;
  concurrency?: number;
  onEvent?: (event: CheckSessionEvent) => void;
  labels?: RunAllOptions["labels"];
  docker?: RunAllOptions["docker"];
  now?: () => Date;
  /** Stand-ins for tests. */
  runGeneration?: (options: RunGenerationOptions) => ReturnType<typeof runGeneration>;
  runAll?: (options: RunAllOptions) => Promise<RunAllResult>;
  createJudge?: typeof createJudge;
}

export interface CheckSessionResult {
  check: CheckSession;
  /** `<outDir>/checks/<checkId>/` */
  dir: string;
}

/**
 * How the budget left after writing tasks is split: the judge (when on) gets
 * a quarter, the agents the rest. The config's own limits still cap each.
 */
export function splitBudget(options: {
  totalUsd: number;
  generationUsd: number;
  judge: boolean;
  agentsLimitUsd: number;
  judgeLimitUsd?: number;
}): { agentsUsd: number; judgeUsd: number } {
  const left = Math.max(0, options.totalUsd - options.generationUsd);
  const judgeUsd = options.judge
    ? Math.min(left * JUDGE_BUDGET_SHARE, options.judgeLimitUsd ?? Number.POSITIVE_INFINITY)
    : 0;
  return { agentsUsd: Math.min(left - judgeUsd, options.agentsLimitUsd), judgeUsd };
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

  // 1. Tasks, proved by their reference solutions. Generation may use the whole budget.
  const { generation } = await (options.runGeneration ?? runGeneration)({
    startUrl: options.startUrl,
    loaded,
    llm: new LlmGateway({ apiKey: options.modelKey, maxUsd: budgetUsd, cacheDir }),
    keys: options.secrets.filter((s) => s.secret.name !== options.modelKey.name),
    tasksDir,
    ...(options.generatorModel === undefined ? {} : { model: options.generatorModel }),
    ...(options.count === undefined ? {} : { count: options.count }),
    ...(options.maxPages === undefined ? {} : { maxPages: options.maxPages }),
    ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
    onEvent: (event) => emit({ type: "generation", event }),
    ...labels,
    ...docker,
  });
  const tasks = generation.tasks.flatMap((t) =>
    t.status === "accepted" && t.taskDir !== undefined ? [loadTask(t.taskDir)] : [],
  );

  // 2. The agents on those tasks, with what's left.
  const { agentsUsd, judgeUsd } = splitBudget({
    totalUsd: budgetUsd,
    generationUsd: generation.costUsd,
    judge: options.judge,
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
            llm: new LlmGateway({ apiKey: options.modelKey, maxUsd: judgeUsd, cacheDir }),
            model: loaded.config.judge?.model ?? DEFAULT_JUDGE_MODEL,
          })
        : undefined;
    result = await (options.runAll ?? runAll)({
      loaded: forRuns,
      tasks,
      secrets: options.secrets,
      ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
      ...(judge === undefined ? {} : { judge }),
      onEvent: (event) => emit({ type: "run", event }),
      ...labels,
      ...docker,
    });
  }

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
    models: [...options.models],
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
  return { check, dir };
}

function checkRun(run: FinishedRun, store: RunStore, docsUrl: string): CheckRun {
  return {
    runId: run.runId,
    taskId: run.run.task.manifest.id,
    model: run.run.model,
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
  return {
    taskId: id,
    title: generation.tasks.find((t) => t.taskId === id)?.title ?? task.manifest.title,
    runs: mine.length,
    pass: count("pass"),
    fail: count("fail"),
    incomplete: count("incomplete"),
    error: count("error"),
    ...summarize(mine),
  };
}
