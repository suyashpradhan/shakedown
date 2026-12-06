import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CalibrationReport,
  CalibrationReportSchema,
  type CalibrationSet,
  CalibrationSetSchema,
  type Labels,
  LabelsSchema,
  parseOrThrow,
  SCHEMA_VERSION,
  ShakedownError,
} from "@shakedown-dev/schemas";
import { writeAtomic } from "../atomic-write.js";
import { parseHttpRecords } from "../checks.js";
import { readJsonFile } from "../json-file.js";
import { dropNoisyFiles } from "../judge/evidence.js";
import type { JudgeInput } from "../judge/judge.js";
import { RUN_FILES, RunStore } from "../run-store.js";
import { loadTask, type Task } from "../tasks.js";

// Reading and writing the calibration set (ADR 0033). The set is a folder:
// `set.json`, `labels.json`, `report.json`, `runs/<id>/` in the usual run
// layout, and `tasks/<taskId>/` as the tasks were when the runs were made.

export const DEFAULT_CALIBRATION_DIR = "calibration";

export const CALIBRATION_FILES = {
  set: "set.json",
  labels: "labels.json",
  report: "report.json",
} as const;

const HINT = "Build the set first: see docs/calibration.md.";

export function readCalibrationSet(dir: string): CalibrationSet {
  const path = join(dir, CALIBRATION_FILES.set);
  if (!existsSync(path)) {
    throw new ShakedownError("INVALID_ARGUMENT", `no calibration set at ${dir}`, { hint: HINT });
  }
  return parseOrThrow(CalibrationSetSchema, readJson(path), {
    code: "RUN_UNREADABLE",
    source: path,
  });
}

/** The labels so far; none if nobody has labelled yet. */
export function readLabels(dir: string): Labels {
  const path = join(dir, CALIBRATION_FILES.labels);
  if (!existsSync(path)) return { schemaVersion: SCHEMA_VERSION, labels: [] };
  return parseOrThrow(LabelsSchema, readJson(path), { code: "RUN_UNREADABLE", source: path });
}

export function writeLabels(dir: string, labels: Labels): void {
  writeAtomic(join(dir, CALIBRATION_FILES.labels), json(LabelsSchema.parse(labels)));
}

export function writeReport(dir: string, report: CalibrationReport): void {
  writeAtomic(join(dir, CALIBRATION_FILES.report), json(CalibrationReportSchema.parse(report)));
}

/** A task as the set's runs saw it. */
export function calibrationTask(dir: string, taskId: string): Task {
  return loadTask(join(dir, "tasks", taskId));
}

/** What the judge reads for a run of the set: the same as it reads at the end of a live run. */
export function judgeInputFor(dir: string, runId: string, task: Task): JudgeInput {
  const store = new RunStore(dir);
  const { verdict } = store.read(runId);
  if (verdict === undefined) {
    throw new ShakedownError("RUN_UNREADABLE", `${store.runDir(runId)} has no verdict`, {
      hint: "The run never finished. Take it out of the calibration set, or build the set again.",
    });
  }
  const diffPath = join(store.runDir(runId), RUN_FILES.diff);
  return {
    manifest: task.manifest,
    prompt: task.prompt,
    steps: store.readTrajectory(runId),
    http: store.readHttp(runId),
    diff: existsSync(diffPath) ? readFileSync(diffPath, "utf8") : "",
    results: verdict.checks,
  };
}

/**
 * Copies a finished run into the set as `<toDir>/runs/<newId>/`, keeping what
 * the judge reads. HTTP bodies and headers, lockfile diffs and the agent's raw
 * output stay behind: the judge doesn't read them, and the set is committed.
 */
export function copyRunInto(fromRoot: string, runId: string, toDir: string, newId: string): void {
  const from = new RunStore(fromRoot).runDir(runId);
  const to = new RunStore(toDir).runDir(newId);
  if (existsSync(to)) {
    throw new ShakedownError("INVALID_ARGUMENT", `${to} already exists`, {
      hint: "Choose another id, or delete that folder first.",
    });
  }
  mkdirSync(to, { recursive: true });
  for (const file of [RUN_FILES.meta, RUN_FILES.trajectory, RUN_FILES.verdict]) {
    copyFileSync(join(from, file), join(to, file));
  }
  const diff = join(from, RUN_FILES.diff);
  if (existsSync(diff)) {
    writeFileSync(join(to, RUN_FILES.diff), dropNoisyFiles(readFileSync(diff, "utf8")));
  }
  const http = join(from, RUN_FILES.http);
  if (existsSync(http)) {
    const exchanges = parseHttpRecords(readFileSync(http, "utf8")).map((h) => {
      const { body: _body, ...request } = h.request;
      return {
        ...h,
        request: { ...request, headers: {} },
        ...(h.response ? { response: { status: h.response.status, headers: {} } } : {}),
      };
    });
    writeFileSync(
      join(to, RUN_FILES.http),
      exchanges.map((h) => `${JSON.stringify(h)}\n`).join(""),
    );
  }
}

function readJson(path: string): unknown {
  return readJsonFile(path);
}

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}
