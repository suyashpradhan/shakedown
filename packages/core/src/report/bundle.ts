import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CheckExperiments,
  type CheckFixes,
  PathSafeIdSchema,
  type ReportBundle,
  type ReportListing,
  type ReportProblem,
  type ReportTask,
  type RunDetail,
  SCHEMA_VERSION,
  ShakedownError,
} from "@shakedown-dev/schemas";
import { ANALYSIS_FILE, findCheck, readCheck } from "../analyze/analysis.js";
import { CHECK_FILE, CHECKS_DIR } from "../check-session/session.js";
import { EXPERIMENTS_FILE, experimentFor, readExperiments } from "../experiment/verify.js";
import { FIXES_FILE, readAnalysis, readFixes } from "../fix/fixes.js";
import { RUN_FILES, RunStore } from "../run-store.js";
import { loadTask, TASK_FILE } from "../tasks.js";

// Reads a check's saved files into the report bundle the dashboard renders
// (ADR 0050). Read-only: nothing here writes. The files stay the source of
// truth; the bundle is built from them on every request.

/** Every check under `<outDir>/checks/`, newest first. A damaged one is listed with its problem. */
export function listReports(outDir: string): ReportListing[] {
  const root = join(outDir, CHECKS_DIR);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter(
      (e) =>
        e.isDirectory() &&
        PathSafeIdSchema.safeParse(e.name).success &&
        existsSync(join(root, e.name, CHECK_FILE)),
    )
    .map((e) => e.name)
    .sort()
    .reverse()
    .map((checkId): ReportListing => {
      const dir = join(root, checkId);
      try {
        const check = readCheck(dir);
        const analysis = attempt(() => readAnalysis(dir));
        return {
          checkId,
          startUrl: check.startUrl,
          startedAt: check.startedAt,
          models: check.models.map((m) => m.id),
          runs: check.runs.length,
          passRate: check.passRate,
          score: analysis.ok ? (analysis.value.score?.value ?? null) : null,
          costUsd: check.costUsd.total,
        };
      } catch (error) {
        return { checkId, problem: (error as Error).message };
      }
    });
}

/**
 * One check's report bundle. Files that are missing are null (the check
 * wasn't analysed, or no fix was written); files that can't be read are
 * null too, and listed in `problems`, so the rest still shows.
 *
 * @throws ShakedownError `INVALID_ARGUMENT` when there's no such check;
 *   `RUN_UNREADABLE` when its `check.json` can't be read
 */
export function readReport(outDir: string, checkId: string): ReportBundle {
  const id = PathSafeIdSchema.safeParse(checkId);
  if (!id.success) {
    throw new ShakedownError("INVALID_ARGUMENT", `${JSON.stringify(checkId)} is not a check id`, {
      hint: "Check ids are the folder names under .shakedown/checks/.",
    });
  }
  const dir = findCheck(outDir, id.data);
  const check = readCheck(dir);
  const problems: ReportProblem[] = [];
  const optional = <T>(file: string, read: () => T | undefined): T | null => {
    if (!existsSync(join(dir, file))) return null;
    const result = attempt(read);
    if (result.ok) return result.value ?? null;
    problems.push(problemOf(file, result.error));
    return null;
  };
  const analysis = optional(ANALYSIS_FILE, () => readAnalysis(dir));
  const fixes = optional(FIXES_FILE, () => readFixes(dir));
  const experiments = optional(EXPERIMENTS_FILE, () => readExperiments(dir));
  return {
    schemaVersion: SCHEMA_VERSION,
    checkId: id.data,
    check,
    tasks: readTasks(join(dir, "tasks"), problems),
    analysis,
    fixes,
    experiments,
    outdatedExperiments: outdated(fixes, experiments),
    problems,
  };
}

/** Experiments whose fix was written again or removed since: the CLI's rule (`experimentFor`). */
function outdated(fixes: CheckFixes | null, experiments: CheckExperiments | null): string[] {
  if (experiments === null) return [];
  return experiments.experiments.flatMap((record) => {
    const fix = fixes?.fixes.find((f) => f.status === "proposed" && f.id === record.fixId);
    const current =
      fix !== undefined && fix.status === "proposed" && experimentFor(fix, [record]) !== undefined;
    return current ? [] : [record.fixId];
  });
}

/**
 * Everything saved for one run.
 *
 * @throws ShakedownError `INVALID_ARGUMENT` when there's no such run;
 *   `RUN_UNREADABLE` when its files can't be read
 */
export function readRunDetail(outDir: string, runId: string): RunDetail {
  const store = new RunStore(outDir);
  const dir = store.runDir(runId);
  if (!existsSync(join(dir, RUN_FILES.meta))) {
    throw new ShakedownError("INVALID_ARGUMENT", `no run ${runId} in ${store.runsDir}`, {
      hint: "Run ids are the folder names under .shakedown/runs/.",
    });
  }
  const { meta, verdict } = store.read(runId);
  const trajectoryPath = join(dir, RUN_FILES.trajectory);
  const diffPath = join(dir, RUN_FILES.diff);
  return {
    schemaVersion: SCHEMA_VERSION,
    runId: meta.runId,
    meta,
    ...(verdict === undefined ? {} : { verdict }),
    trajectory: existsSync(trajectoryPath) ? store.readTrajectory(runId) : [],
    http: store.readHttp(runId),
    diff: existsSync(diffPath) ? readFileSync(diffPath, "utf8") : "",
  };
}

/** The check's own copy of its tasks, sorted by id. A task that won't load is a problem, not an error. */
function readTasks(tasksDir: string, problems: ReportProblem[]): ReportTask[] {
  if (!existsSync(tasksDir)) return [];
  const tasks: ReportTask[] = [];
  for (const entry of readdirSync(tasksDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !existsSync(join(tasksDir, entry.name, TASK_FILE))) continue;
    const loaded = attempt(() => loadTask(join(tasksDir, entry.name)));
    if (loaded.ok) tasks.push({ manifest: loaded.value.manifest, prompt: loaded.value.prompt });
    else problems.push(problemOf(`tasks/${entry.name}`, loaded.error));
  }
  return tasks.sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
}

function problemOf(file: string, error: unknown): ReportProblem {
  if (!(error instanceof ShakedownError)) throw error;
  return {
    file,
    message: error.message,
    ...(error.hint === undefined ? {} : { hint: error.hint }),
  };
}

type Attempt<T> = { ok: true; value: T } | { ok: false; error: unknown };

function attempt<T>(read: () => T): Attempt<T> {
  try {
    return { ok: true, value: read() };
  } catch (error) {
    return { ok: false, error };
  }
}
