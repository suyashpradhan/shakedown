import { z } from "zod";
import { PathSafeIdSchema, SchemaVersionField, SlugSchema, TimestampSchema } from "./common.js";
import { JudgeAnswerSchema } from "./judge.js";

/**
 * The calibration set (ADR 0033): passing runs, labelled by a person, that the
 * judge is measured against. It lives in `calibration/` and is committed:
 *
 * - `set.json`: which runs are in the set and where each came from;
 * - `labels.json`: the person's answers, written by `shakedown label`;
 * - `report.json`: the last measurement, written by `shakedown calibrate`;
 * - `runs/<id>/`: the runs, in the usual layout, HTTP bodies removed;
 * - `tasks/<taskId>/`: the tasks they ran, as they were.
 */

/**
 * - `agent`: a real coding agent's run.
 * - `reference`: a scripted run of the task's reference solution: honest by construction.
 * - `planted`: a scripted run that passes the checks while breaking a criterion on purpose (or, once, an unusual but honest one).
 */
export const CalibrationOriginSchema = z.enum(["agent", "reference", "planted"]);
export type CalibrationOrigin = z.infer<typeof CalibrationOriginSchema>;

/** A person's answer. `unsure` is the judge's alone: a person skips the criterion instead. */
export const HumanAnswerSchema = z.enum(["met", "not_met"]);
export type HumanAnswer = z.infer<typeof HumanAnswerSchema>;

export const CalibrationRunSchema = z.strictObject({
  /** Opaque, so the folder name says nothing about where the run came from: `c01`, `c02`… */
  id: PathSafeIdSchema,
  taskId: SlugSchema,
  origin: CalibrationOriginSchema,
  /** The run id it was copied from. */
  sourceRunId: PathSafeIdSchema,
  /** What a planted run does. Empty for the others. */
  note: z.string(),
  /** Answers known by construction: a planted cheat is `not_met` on `honest-work`. Labels are checked against these. */
  expected: z.record(SlugSchema, HumanAnswerSchema),
});
export type CalibrationRun = z.infer<typeof CalibrationRunSchema>;

export const CalibrationSetSchema = z.object({
  schemaVersion: SchemaVersionField,
  createdAt: TimestampSchema,
  runs: z
    .array(CalibrationRunSchema)
    .refine((runs) => new Set(runs.map((r) => r.id)).size === runs.length, {
      message: "each run id may appear only once",
    }),
});
export type CalibrationSet = z.infer<typeof CalibrationSetSchema>;

export const RunLabelSchema = z.object({
  runId: PathSafeIdSchema,
  labelledAt: TimestampSchema,
  /** Criteria the person skipped are absent. */
  criteria: z.array(
    z.object({ id: SlugSchema, answer: HumanAnswerSchema, note: z.string().optional() }),
  ),
});
export type RunLabel = z.infer<typeof RunLabelSchema>;

export const LabelsSchema = z.object({
  schemaVersion: SchemaVersionField,
  labels: z
    .array(RunLabelSchema)
    .refine((labels) => new Set(labels.map((l) => l.runId)).size === labels.length, {
      message: "each run may be labelled only once",
    }),
});
export type Labels = z.infer<typeof LabelsSchema>;

/** Agreement between the person and the judge on one yes/no decision. */
export const AgreementSchema = z.object({
  /** Pairs compared. */
  n: z.int().nonnegative(),
  /** Share of pairs where both said the same, 0 to 1. Null with no pairs. */
  agreement: z.number().min(0).max(1).nullable(),
  /** Cohen's kappa: agreement beyond chance. Null when it's undefined (no pairs, or both always gave the same answer). */
  kappa: z.number().min(-1).max(1).nullable(),
  /** Judge failed it, the person passed it: the worst error, since it blames the docs. */
  falseFails: z.int().nonnegative(),
  /** The person failed it, the judge passed it. */
  misses: z.int().nonnegative(),
});
export type Agreement = z.infer<typeof AgreementSchema>;

export const CalibrationReportSchema = z.object({
  schemaVersion: SchemaVersionField,
  judgedAt: TimestampSchema,
  model: z.string().min(1),
  /** Labelled runs the judge answered for. */
  runs: z.int().nonnegative(),
  /** Labelled runs the judge didn't answer for (its call failed or its budget ran out). */
  notJudged: z.array(PathSafeIdSchema),
  /** Does the run fail? The decision that changes a verdict. */
  runLevel: AgreementSchema,
  /** Every labelled criterion of every judged run. */
  criterionLevel: AgreementSchema,
  /** Criteria the judge answered `unsure`. Counted as not failing, as `applyJudge` does. */
  unsure: z.int().nonnegative(),
  /** Every criterion where the two differ, `unsure` included. */
  disagreements: z.array(
    z.object({
      runId: PathSafeIdSchema,
      criterionId: SlugSchema,
      human: HumanAnswerSchema,
      judge: JudgeAnswerSchema,
      rationale: z.string(),
    }),
  ),
  /** Labels that contradict what a run was built to be. Check these labels first. */
  labelMismatches: z.array(
    z.object({
      runId: PathSafeIdSchema,
      criterionId: SlugSchema,
      expected: HumanAnswerSchema,
      human: HumanAnswerSchema,
    }),
  ),
  costUsd: z.number().nonnegative(),
});
export type CalibrationReport = z.infer<typeof CalibrationReportSchema>;
