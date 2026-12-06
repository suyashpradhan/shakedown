import { z } from "zod";
import { CheckAnalysisSchema } from "./analysis.js";
import { CheckSessionSchema } from "./check-session.js";
import { PathSafeIdSchema, SchemaVersionField, SlugSchema, TimestampSchema } from "./common.js";
import { CheckExperimentsSchema } from "./experiment.js";
import { CheckFixesSchema } from "./fix.js";
import { HttpExchangeSchema } from "./http.js";
import { RunMetaSchema, VerdictSchema } from "./run.js";
import { TaskManifestSchema } from "./task.js";
import { TrajectoryStepSchema } from "./trajectory.js";

// What the dashboard renders (ADR 0050). One check's saved files, joined into
// one object, so the dashboard's components take it as props and Phase 5's
// share pages can render the same thing from an uploaded file. A run's full
// record is a separate, larger object, read when a run is opened.

/** A file of the check that couldn't be read: the rest of the report still shows. */
export const ReportProblemSchema = z.strictObject({
  /** The file's name in the check's folder, e.g. `analysis.json`, or `tasks/<id>`. */
  file: z.string().min(1),
  message: z.string().min(1),
  hint: z.string().optional(),
});
export type ReportProblem = z.infer<typeof ReportProblemSchema>;

/** A task as the check ran it: from the check's own copy in `tasks/`. */
export const ReportTaskSchema = z.strictObject({
  manifest: TaskManifestSchema,
  /** The contents of `prompt.md`. */
  prompt: z.string(),
});
export type ReportTask = z.infer<typeof ReportTaskSchema>;

export const ReportBundleSchema = z.strictObject({
  schemaVersion: SchemaVersionField,
  checkId: PathSafeIdSchema,
  check: CheckSessionSchema,
  tasks: z.array(ReportTaskSchema),
  /** Null until the check is analysed (`shakedown analyze`), or when the file is damaged. */
  analysis: CheckAnalysisSchema.nullable(),
  fixes: CheckFixesSchema.nullable(),
  experiments: CheckExperimentsSchema.nullable(),
  /**
   * Fix ids whose experiment isn't about the fix now in `fixes.json`: the fix
   * was written again since (its change hashes differently), or is gone. The
   * dashboard can't hash in the browser, so the server decides (ADR 0053).
   */
  outdatedExperiments: z.array(SlugSchema),
  problems: z.array(ReportProblemSchema),
});
export type ReportBundle = z.infer<typeof ReportBundleSchema>;

/** One check in the list: enough for the Overview's trend and a link. */
export const ReportListingSchema = z.strictObject({
  checkId: PathSafeIdSchema,
  /** Absent when `check.json` couldn't be read; then `problem` says why. */
  startUrl: z.string().optional(),
  startedAt: TimestampSchema.optional(),
  models: z.array(z.string()).optional(),
  runs: z.number().int().nonnegative().optional(),
  passRate: z.number().min(0).max(1).nullable().optional(),
  /** The Shakedown Score, 0 to 100; null when the check isn't analysed or no run counted. */
  score: z.number().min(0).max(100).nullable().optional(),
  costUsd: z.number().nonnegative().optional(),
  problem: z.string().optional(),
});
export type ReportListing = z.infer<typeof ReportListingSchema>;

/** Everything saved for one run, for the Run detail page. */
export const RunDetailSchema = z.strictObject({
  schemaVersion: SchemaVersionField,
  runId: PathSafeIdSchema,
  meta: RunMetaSchema,
  /** Absent if the run never finished. */
  verdict: VerdictSchema.optional(),
  trajectory: z.array(TrajectoryStepSchema),
  http: z.array(HttpExchangeSchema),
  /** `workspace.diff`: what the agent changed, as a unified diff. Empty when nothing changed. */
  diff: z.string(),
});
export type RunDetail = z.infer<typeof RunDetailSchema>;
