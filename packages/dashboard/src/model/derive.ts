import type {
  CheckSession,
  Difficulty,
  ReportBundle,
  ReportListing,
  ReportTask,
} from "@shakedown-dev/schemas";

// What the pages show, worked out from a report bundle. Pure functions, so the
// numbers are tested without rendering anything.

type Status = CheckSession["runs"][number]["status"];

export interface Tally {
  runs: number;
  pass: number;
  fail: number;
  incomplete: number;
  error: number;
  /** Passes over runs that didn't hit an infrastructure error, as the CLI counts it. */
  passRate: number | null;
}

function tally(statuses: readonly Status[]): Tally {
  const t = { runs: statuses.length, pass: 0, fail: 0, incomplete: 0, error: 0 };
  for (const s of statuses) t[s] += 1;
  const counted = t.runs - t.error;
  return { ...t, passRate: counted > 0 ? t.pass / counted : null };
}

export interface ModelRow extends Tally {
  /** `provider/id`. */
  model: string;
  /** The Shakedown Score from this model's runs alone, when analysed. */
  score: number | null;
}

/** Pass rate per model, in the order the check listed its models. */
export function modelRows(bundle: ReportBundle): ModelRow[] {
  const scores = new Map(bundle.analysis?.score?.models.map((m) => [m.model, m.value]) ?? []);
  return bundle.check.models.map((m) => {
    const model = `${m.provider}/${m.id}`;
    const statuses = bundle.check.runs
      .filter((r) => r.model.provider === m.provider && r.model.id === m.id)
      .map((r) => r.status);
    return { model, ...tally(statuses), score: scores.get(model) ?? null };
  });
}

export interface TaskRow extends Tally {
  taskId: string;
  title: string;
  /** Absent when the check's copy of the task couldn't be read. */
  task?: ReportTask;
  difficulty?: Difficulty;
  score: number | null;
  docsPagesRead: number | null;
  passedWithoutDocs: number;
}

/** One row per task the check ran, in the check's order, joined with its manifest and score. */
export function taskRows(bundle: ReportBundle): TaskRow[] {
  const tasks = new Map(bundle.tasks.map((t) => [t.manifest.id, t]));
  const scores = new Map(bundle.analysis?.score?.tasks.map((t) => [t.taskId, t.value]) ?? []);
  return bundle.check.tasks.map((summary) => {
    const task = tasks.get(summary.taskId);
    return {
      taskId: summary.taskId,
      title: summary.title,
      ...(task ? { task, difficulty: task.manifest.difficulty } : {}),
      runs: summary.runs,
      pass: summary.pass,
      fail: summary.fail,
      incomplete: summary.incomplete,
      error: summary.error,
      passRate: summary.passRate,
      score: scores.get(summary.taskId) ?? null,
      docsPagesRead: summary.docsPagesRead,
      passedWithoutDocs: summary.passedWithoutDocs,
    };
  });
}

export interface TrendPoint {
  checkId: string;
  startedAt: string;
  score: number | null;
  passRate: number | null;
}

/**
 * Earlier checks of the same docs site, oldest first, ending with this one.
 * Only the same host: a trend across different products means nothing.
 */
export function siteTrend(listing: readonly ReportListing[], bundle: ReportBundle): TrendPoint[] {
  const host = hostOf(bundle.check.startUrl);
  return listing
    .filter(
      (l): l is ReportListing & { startUrl: string; startedAt: string } =>
        l.startUrl !== undefined &&
        l.startedAt !== undefined &&
        hostOf(l.startUrl) === host &&
        l.startedAt <= bundle.check.startedAt,
    )
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    .map((l) => ({
      checkId: l.checkId,
      startedAt: l.startedAt,
      score: l.score ?? null,
      passRate: l.passRate ?? null,
    }));
}

/** A URL's host, or the text itself when it isn't a URL. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Wall-clock time of the check, start to end. */
export function checkDurationMs(check: CheckSession): number {
  return Date.parse(check.endedAt) - Date.parse(check.startedAt);
}

export interface CostLine {
  label: string;
  usd: number;
}

/** What the check spent, by stage, leaving out stages that didn't run. */
export function costLines(check: CheckSession): CostLine[] {
  const c = check.costUsd;
  const lines: Array<[string, number | undefined]> = [
    ["Writing tasks", c.generation],
    ["Agents", c.agents],
    ["Judge", check.judge ? c.judge : undefined],
    ["Explaining failures", c.analysis],
    ["Writing fixes", c.fixes],
    ["Testing fixes", c.verify],
  ];
  return lines.flatMap(([label, usd]) => (usd === undefined ? [] : [{ label, usd }]));
}

/** The newest check that can be shown: where `/` takes you. */
export function newestReadable(listing: readonly ReportListing[]): ReportListing | undefined {
  return listing.find((l) => l.problem === undefined);
}
