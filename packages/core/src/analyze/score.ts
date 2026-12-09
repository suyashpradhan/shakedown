import type { RunClassification, RunSummary, ShakedownScore } from "@shakedownhq/schemas";

// The Shakedown Score (ADR 0047), in one sentence: the average, across tasks,
// of how often agents passed, with a pass that needed wrong requests to the
// product first counting three quarters, and one that worked around wrong docs
// counting half (ADR 0078).

/** What a pass that guessed first is worth. */
export const GUESSED_PASS_CREDIT = 0.75;

/**
 * What a pass that worked around wrong docs is worth (ADR 0078): less than a
 * guess, because the docs misled rather than fell short.
 */
export const WORKED_AROUND_PASS_CREDIT = 0.5;

/**
 * True when a passing run made a wrong request to the product before it
 * succeeded: one the product answered with an error, or that got no answer.
 * With an `httpRequestMade` check, only those before the first request the
 * check accepts count. Requests the sandbox blocked never count: they went to
 * other hosts (a search engine, the product's website), and whether they're
 * blocked is Shakedown's allowlist, not the product's answer.
 */
export function guessedFirst(summary: RunSummary): boolean {
  const { failedBeforeFirstHit, blockedBeforeFirstHit, failed, blocked } = summary.http;
  if (failedBeforeFirstHit === null) return failed - blocked > 0;
  return failedBeforeFirstHit - (blockedBeforeFirstHit ?? 0) > 0;
}

/**
 * Scores a check's runs. Left out: runs with an infrastructure error, and
 * failed runs classified `task_defect` (the test was wrong) or `environment`
 * (Shakedown's sandbox was). A failed run with no classification counts.
 * Each task weighs the same, however many runs it has. Null when no run counts.
 */
export function shakedownScore(
  summaries: readonly RunSummary[],
  classifications: readonly RunClassification[],
): ShakedownScore | null {
  const blamed = new Map<string, "taskDefect" | "environment">();
  const classified = new Set<string>();
  for (const c of classifications) {
    if (c.status !== "classified") continue;
    classified.add(c.runId);
    if (c.category === "task_defect") blamed.set(c.runId, "taskDefect");
    if (c.category === "environment") blamed.set(c.runId, "environment");
  }

  const leftOut = { errors: 0, taskDefect: 0, environment: 0 };
  let passed = 0;
  let guessed = 0;
  let worked = 0;
  let unclassified = 0;
  const counted: Array<{ taskId: string; model: string; credit: number }> = [];
  for (const s of summaries) {
    if (s.status === "error") {
      leftOut.errors += 1;
      continue;
    }
    const blame = s.status === "pass" ? undefined : blamed.get(s.runId);
    if (blame !== undefined) {
      leftOut[blame] += 1;
      continue;
    }
    let credit = 0;
    if (s.status === "pass") {
      passed += 1;
      if (s.workedAround !== undefined) {
        worked += 1;
        credit = WORKED_AROUND_PASS_CREDIT;
      } else {
        const guess = guessedFirst(s);
        if (guess) guessed += 1;
        credit = guess ? GUESSED_PASS_CREDIT : 1;
      }
    } else if (!classified.has(s.runId)) {
      unclassified += 1;
    }
    counted.push({ taskId: s.taskId, model: s.model, credit });
  }
  if (counted.length === 0) return null;

  const tasks = groups(counted, (r) => r.taskId).map(([taskId, runs]) => ({
    taskId,
    value: percent(meanOverTasks(runs)),
    counted: runs.length,
  }));
  const models = groups(counted, (r) => r.model).map(([model, runs]) => ({
    model,
    value: percent(meanOverTasks(runs)),
    counted: runs.length,
  }));
  return {
    value: percent(meanOverTasks(counted)),
    counted: counted.length,
    passed,
    guessed,
    workedAround: worked,
    leftOut,
    unclassified,
    tasks,
    models,
  };
}

/** The mean over tasks of each task's mean credit. */
function meanOverTasks(runs: ReadonlyArray<{ taskId: string; credit: number }>): number {
  const perTask = groups(runs, (r) => r.taskId).map(
    ([, rs]) => rs.reduce((sum, r) => sum + r.credit, 0) / rs.length,
  );
  return perTask.reduce((sum, v) => sum + v, 0) / perTask.length;
}

/** Groups in first-seen order. */
function groups<T>(items: readonly T[], key: (item: T) => string): Array<[string, T[]]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = map.get(k);
    if (list === undefined) map.set(k, [item]);
    else list.push(item);
  }
  return [...map];
}

const percent = (x: number) => Math.round(x * 100);
