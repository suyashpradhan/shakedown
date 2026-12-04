import { type CalibrationReport, SCHEMA_VERSION, ShakedownError } from "@shakedown-dev/schemas";
import type { RunJudge } from "../judge/judge.js";
import { mapLimit } from "../map-limit.js";
import { compareLabels, type JudgedRun, labelMismatches } from "./agreement.js";
import {
  calibrationTask,
  judgeInputFor,
  readCalibrationSet,
  readLabels,
  writeReport,
} from "./set.js";

// `shakedown calibrate` (ADR 0033): the judge reads every labelled run of the
// set, exactly as it would at the end of a live run, and its answers are
// compared with the person's.

export type CalibrateEvent = { type: "judging"; runId: string; position: number; total: number };

export interface CalibrateOptions {
  dir: string;
  judge: RunJudge;
  /** Recorded in the report. */
  model: string;
  concurrency?: number;
  onEvent?: (event: CalibrateEvent) => void;
}

/** Judges the labelled runs, writes `report.json`, and returns it. */
export async function calibrate(options: CalibrateOptions): Promise<CalibrationReport> {
  const { dir, judge, model, onEvent = () => {} } = options;
  const set = readCalibrationSet(dir);
  const { labels } = readLabels(dir);
  const labelled = set.runs.flatMap((run) => {
    const label = labels.find((l) => l.runId === run.id);
    return label === undefined || label.criteria.length === 0 ? [] : [{ run, label }];
  });
  if (labelled.length === 0) {
    throw new ShakedownError("INVALID_ARGUMENT", `no labelled runs in ${dir}`, {
      hint: "Label the runs first: shakedown label",
    });
  }

  let started = 0;
  let costUsd = 0;
  const answers = await mapLimit(labelled, options.concurrency ?? 3, async ({ run, label }) => {
    onEvent({ type: "judging", runId: run.id, position: ++started, total: labelled.length });
    const input = judgeInputFor(dir, run.id, calibrationTask(dir, run.taskId));
    const result = await judge(input);
    if (result.status !== "judged") return { run, judged: undefined };
    costUsd += result.costUsd;
    return { run, judged: { run, label, criteria: result.criteria } satisfies JudgedRun };
  });

  const judged = answers.flatMap((a) => (a.judged === undefined ? [] : [a.judged]));
  const report: CalibrationReport = {
    schemaVersion: SCHEMA_VERSION,
    judgedAt: new Date().toISOString(),
    model,
    runs: judged.length,
    notJudged: answers.filter((a) => a.judged === undefined).map((a) => a.run.id),
    ...compareLabels(judged),
    labelMismatches: labelMismatches(set.runs, labels),
    costUsd,
  };
  writeReport(dir, report);
  return report;
}
