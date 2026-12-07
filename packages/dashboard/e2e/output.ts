import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ReportBundle, RunDetail } from "@shakedownhq/schemas";
import { bundle, laterBundle, runDetail, shareBundle } from "../src/testing/fixtures.js";

// A made-up output folder for the smoke test (ADR 0055): the dashboard's own
// test fixtures, written as the files `shakedown check` saves, so the real
// `shakedown view` reads them through core's real readers.

/**
 * Writes two checks of one site, and two runs, under `<dir>/checks` and
 * `<dir>/runs`: run-6, which the findings link to, and run-1, which Enter
 * opens from the first task card. A run the page asks for and can't find is a
 * 404 in the console, which fails the test (page-errors.ts).
 */
export function writeOutput(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
  for (const report of [bundle(), laterBundle()]) writeCheck(dir, report);
  writeRun(dir, runDetail());
  writeRun(dir, firstRun());
}

/** Run-1 as the check lists it: a pass of the hourly forecast. */
function firstRun(): RunDetail {
  const base = runDetail();
  const at = { runId: "run-1" };
  return {
    ...base,
    ...at,
    meta: { ...base.meta, ...at, taskId: "hourly-forecast", repeatIndex: 0 },
    verdict: base.verdict && { ...base.verdict, ...at, status: "pass", reasons: [] },
  };
}

/** Writes a share bundle of the first check, as `shakedown share --dry-run` would (ADR 0059). */
export function writeShare(path: string): void {
  json(path, shareBundle());
}

function writeCheck(dir: string, report: ReportBundle): void {
  const checkDir = join(dir, "checks", report.checkId);
  json(join(checkDir, "check.json"), report.check);
  if (report.analysis) json(join(checkDir, "analysis.json"), report.analysis);
  if (report.fixes) json(join(checkDir, "fixes.json"), report.fixes);
  if (report.experiments) json(join(checkDir, "experiments.json"), report.experiments);
  for (const task of report.tasks) {
    const taskDir = join(checkDir, "tasks", task.manifest.id);
    // JSON is YAML, so the manifest is written as JSON.
    json(join(taskDir, "task.yaml"), task.manifest);
    write(join(taskDir, "prompt.md"), task.prompt);
  }
}

function writeRun(dir: string, run: RunDetail): void {
  const runDir = join(dir, "runs", run.runId);
  json(join(runDir, "meta.json"), run.meta);
  if (run.verdict) json(join(runDir, "verdict.json"), run.verdict);
  write(join(runDir, "trajectory.jsonl"), lines(run.trajectory));
  write(join(runDir, "http.jsonl"), lines(run.http));
  write(join(runDir, "workspace.diff"), run.diff);
}

const lines = (items: readonly unknown[]) => items.map((i) => `${JSON.stringify(i)}\n`).join("");
const json = (path: string, value: unknown) => write(path, `${JSON.stringify(value, null, 2)}\n`);

function write(path: string, text: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
}
